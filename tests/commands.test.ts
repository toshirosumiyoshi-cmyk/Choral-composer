import { describe, expect, it } from 'vitest';
import {
  addTie,
  deleteEvents,
  fillRests,
  insertEvent,
  mergeEvents,
  replacePitch,
  resizeEvent,
  setAlter,
  shiftOctave,
  splitEvent,
} from '../src/commands/edit';
import { commit, createHistory, redo, undo } from '../src/commands/history';
import { computeMeasures } from '../src/domain/measures';
import { createProject, laneEvents } from '../src/domain/project';
import { parseSpn } from '../src/domain/pitch';
import { rat, type Rational } from '../src/domain/rational';
import type { Project } from '../src/domain/types';
import { validateProject } from '../src/domain/validate';
import type { CommandResult } from '../src/commands/result';

function ok<T extends object>(r: CommandResult<T>) {
  if (!r.ok) throw new Error(r.error.message);
  expect(validateProject(r.project)).toEqual([]);
  return r;
}

function put(p: Project, lane: string, onset: Rational, dur: Rational, spn?: string, id?: string): Project {
  return ok(insertEvent(p, { laneId: lane, onset, duration: dur, ...(spn ? { pitch: parseSpn(spn) } : {}), ...(id ? { id } : {}) })).project;
}

/** ド レ ミ ファ（四分×4）を S に置いた状態。 */
function scale(): Project {
  let p = createProject({ measures: 2 });
  ['C5', 'D5', 'E5', 'F5'].forEach((s, i) => (p = put(p, 'S', rat(i), rat(1), s, `n${i + 1}`)));
  return p;
}

describe('挿入', () => {
  it('重なる位置には置けない（無断で上書きしない）', () => {
    const p = scale();
    const r = insertEvent(p, { laneId: 'S', onset: rat(1, 2), duration: rat(1), pitch: parseSpn('G5') });
    expect(r.ok).toBe(false);
  });
  it('曲末を越えると小節が増える', () => {
    let p = createProject({ measures: 1 });
    p = put(p, 'S', rat(3), rat(2), 'C5');
    expect(computeMeasures(p)).toHaveLength(2);
  });
});

describe('T05 削除は後続を詰めない', () => {
  it('後続の開始・長さ不変、空欄が残る', () => {
    const p = scale();
    const r = ok(deleteEvents(p, ['n2']));
    const evs = laneEvents(r.project, 'S');
    expect(evs.map((e) => e.id)).toEqual(['n1', 'n3', 'n4']);
    expect(evs[1]!.onset).toEqual([2, 1]);
    expect(evs[1]!.duration).toEqual([1, 1]);
    expect(Object.values(r.project.events).some((e) => e.kind === 'rest')).toBe(false);
  });
  it('削除した音の歌詞・タイ・スラーも外れる', () => {
    let p = put(createProject({ measures: 1 }), 'S', rat(0), rat(1), 'C5', 'a');
    p = put(p, 'S', rat(1), rat(1), 'C5', 'b');
    p = ok(addTie(p, 'a', 'b')).project;
    p = { ...p, lyrics: [{ verse: 1, noteId: 'a', text: 'あ', syllabic: 'single' }], slurs: [{ id: 's', start: 'a', end: 'b' }] };
    const r = ok(deleteEvents(p, ['a']));
    expect(r.project.ties).toEqual([]);
    expect(r.project.slurs).toEqual([]);
    expect(r.project.lyrics).toEqual([]);
  });
});

describe('T06 音高の上書き', () => {
  it('音価・開始位置・歌詞は不変', () => {
    let p = scale();
    p = { ...p, lyrics: [{ verse: 1, noteId: 'n2', text: 'さ', syllabic: 'single' }] };
    const r = ok(replacePitch(p, 'n2', parseSpn('A5')));
    const e = r.project.events['n2']!;
    expect(e.kind === 'note' && e.pitch).toEqual(parseSpn('A5'));
    expect(e.onset).toEqual([1, 1]);
    expect(e.duration).toEqual([1, 1]);
    expect(r.project.lyrics).toHaveLength(1);
  });
  it('矛盾するタイは確認を求め、許可すれば解除', () => {
    let p = put(createProject({ measures: 1 }), 'S', rat(0), rat(1), 'C5', 'a');
    p = put(p, 'S', rat(1), rat(1), 'C5', 'b');
    p = ok(addTie(p, 'a', 'b')).project;
    const r1 = replacePitch(p, 'b', parseSpn('D5'));
    expect(r1.ok).toBe(false);
    expect(!r1.ok && r1.error.needsConfirmation).toBe(true);
    const r2 = ok(replacePitch(p, 'b', parseSpn('D5'), { breakTies: true }));
    expect(r2.project.ties).toEqual([]);
  });
  it('臨時記号は累積しない絶対設定', () => {
    let p = scale();
    p = ok(setAlter(p, ['n1'], -1)).project;
    p = ok(setAlter(p, ['n1'], -1)).project;
    const e = p.events['n1']!;
    expect(e.kind === 'note' && e.pitch).toEqual(parseSpn('Cb5'));
  });
  it('オクターブ移動は綴りを保つ', () => {
    let p = scale();
    p = ok(setAlter(p, ['n1'], 1)).project;
    p = ok(shiftOctave(p, ['n1'], -1)).project;
    const e = p.events['n1']!;
    expect(e.kind === 'note' && e.pitch).toEqual(parseSpn('C#4'));
  });
});

describe('T07/T08 分割・結合・タイ', () => {
  it('分割で総音価不変、歌詞は最初の音に残る', () => {
    let p = put(createProject({ measures: 1 }), 'S', rat(0), rat(2), 'C5', 'x');
    p = { ...p, lyrics: [{ verse: 1, noteId: 'x', text: 'あ', syllabic: 'single' }] };
    const r = ok(splitEvent(p, 'x', rat(3, 4)));
    const [a, b] = laneEvents(r.project, 'S');
    expect(a!.duration).toEqual([3, 4]);
    expect(b!.onset).toEqual([3, 4]);
    expect(b!.duration).toEqual([5, 4]);
    expect(r.project.lyrics[0]!.noteId).toBe('x');
  });
  it('端点では分割できない', () => {
    const p = put(createProject({ measures: 1 }), 'S', rat(0), rat(2), 'C5', 'x');
    expect(splitEvent(p, 'x', rat(0)).ok).toBe(false);
    expect(splitEvent(p, 'x', rat(2)).ok).toBe(false);
  });
  it('分割→結合で元に戻る（発音数1）', () => {
    const p = put(createProject({ measures: 1 }), 'S', rat(0), rat(2), 'C5', 'x');
    const s = ok(splitEvent(p, 'x', rat(1)));
    const m = ok(mergeEvents(s.project, s.firstId, s.secondId));
    const evs = laneEvents(m.project, 'S');
    expect(evs).toHaveLength(1);
    expect(evs[0]!.duration).toEqual([2, 1]);
  });
  it('タイは2つの記譜音を残す。結合は1つにする', () => {
    let p = put(createProject({ measures: 1 }), 'S', rat(0), rat(1), 'C5', 'a');
    p = put(p, 'S', rat(1), rat(1), 'C5', 'b');
    const t = ok(addTie(p, 'a', 'b'));
    expect(laneEvents(t.project, 'S')).toHaveLength(2);
    expect(t.project.ties).toEqual([{ from: 'a', to: 'b' }]);
    const m = ok(mergeEvents(t.project, 'a', 'b'));
    expect(laneEvents(m.project, 'S')).toHaveLength(1);
    expect(m.project.ties).toEqual([]);
  });
  it('異名同音・異音は結合・タイ不可', () => {
    let p = put(createProject({ measures: 1 }), 'S', rat(0), rat(1), 'C#5', 'a');
    p = put(p, 'S', rat(1), rat(1), 'Db5', 'b');
    expect(mergeEvents(p, 'a', 'b').ok).toBe(false);
    expect(addTie(p, 'a', 'b').ok).toBe(false);
  });
  it('後ろの音に歌詞があれば確認を求める', () => {
    let p = put(createProject({ measures: 1 }), 'S', rat(0), rat(1), 'C5', 'a');
    p = put(p, 'S', rat(1), rat(1), 'C5', 'b');
    p = { ...p, lyrics: [{ verse: 1, noteId: 'b', text: 'い', syllabic: 'single' }] };
    const r = mergeEvents(p, 'a', 'b');
    expect(!r.ok && r.error.needsConfirmation).toBe(true);
    expect(ok(mergeEvents(p, 'a', 'b', { dropSecondLyrics: true })).project.lyrics).toEqual([]);
  });
});

describe('伸縮と休符', () => {
  it('延長は衝突すると拒否、短縮は空欄を残す', () => {
    const p = scale();
    expect(resizeEvent(p, 'n1', rat(2)).ok).toBe(false);
    const r = ok(resizeEvent(p, 'n1', rat(1, 2)));
    expect(laneEvents(r.project, 'S')[1]!.onset).toEqual([1, 1]);
  });
  it('空欄だけを休符で埋める', () => {
    const p = ok(deleteEvents(scale(), ['n2', 'n3'])).project;
    const r = ok(fillRests(p, 'S', rat(0), rat(4)));
    const evs = laneEvents(r.project, 'S');
    expect(evs.map((e) => e.kind)).toEqual(['note', 'rest', 'note']);
    expect(evs[1]!.duration).toEqual([2, 1]);
  });
});

describe('Undo/Redo', () => {
  it('トランザクション単位で戻る・進む', () => {
    let h = createHistory(createProject({ measures: 1 }));
    const p0 = h.present;
    h = commit(h, put(h.present, 'S', rat(0), rat(1), 'C5', 'a'));
    h = commit(h, put(h.present, 'A', rat(0), rat(1), 'E4', 'b'));
    expect(h.present.revision).toBe(2);
    h = undo(h);
    expect(Object.keys(h.present.events)).toEqual(['a']);
    h = undo(h);
    expect(h.present).toBe(p0);
    h = redo(redo(h));
    expect(Object.keys(h.present.events).sort()).toEqual(['a', 'b']);
  });
});
