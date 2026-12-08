import { describe, expect, it } from 'vitest';
import { insertEvent, addTie, setKeyFrom } from '../src/commands/edit';
import { copyRange, deleteRange, moveEvents, pasteClip, resizeStart } from '../src/commands/range';
import type { CommandResult } from '../src/commands/result';
import { degreeSpelling, isWholeStepAfter, movableScale, resolveDegree, solfegeLabel } from '../src/domain/keys';
import { createProject, laneEvents } from '../src/domain/project';
import { formatPitch, parseSpn } from '../src/domain/pitch';
import { rat, type Rational } from '../src/domain/rational';
import type { Project } from '../src/domain/types';
import { validateProject } from '../src/domain/validate';
import * as S from '../src/editor/session';
import { buildPlayNotes, qToSec, secToQ, tempoMap } from '../src/playback/schedule';

function ok<T extends object>(r: CommandResult<T>) {
  if (!r.ok) throw new Error(r.error.message);
  expect(validateProject(r.project)).toEqual([]);
  return r;
}
function put(p: Project, lane: string, onset: Rational, dur: Rational, spn: string, id?: string): Project {
  return ok(insertEvent(p, { laneId: lane, onset, duration: dur, pitch: parseSpn(spn), ...(id ? { id } : {}) })).project;
}
const run = (s: S.Session, ...fns: ((s: S.Session) => S.ActionResult)[]) => fns.reduce((acc, f) => f(acc).session, s);
const names = (s: S.Session, lane: string) =>
  laneEvents(s.history.present, lane).flatMap((e) => (e.kind === 'note' ? [formatPitch(e.pitch)] : []));

describe('T04 移動ド', () => {
  it('ニ長調の移動ドのド・レ・ミは レ・ミ・ファ♯', () => {
    const sc = movableScale({ fifths: 2, mode: 'major' }, 'la');
    expect([0, 1, 2].map((d) => degreeSpelling(sc, d))).toEqual([
      { step: 'D', alter: 0 },
      { step: 'E', alter: 0 },
      { step: 'F', alter: 1 },
    ]);
  });
  it('イ短調：ラ基準は平行長調、ド基準は ド レ ミ♭ … で導音はシ（補正なし＋1）', () => {
    const la = movableScale({ fifths: 0, mode: 'minor' }, 'la');
    expect(resolveDegree(la, 4, 1)).toEqual({ step: 'G', alter: 1 }); // ソ♯ = 導音
    const doS = movableScale({ fifths: 0, mode: 'minor' }, 'do');
    expect(degreeSpelling(doS, 0)).toEqual({ step: 'A', alter: 0 });
    expect(degreeSpelling(doS, 2)).toEqual({ step: 'C', alter: 0 }); // ミ♭ = ハ
    expect(resolveDegree(doS, 6, 1)).toEqual({ step: 'G', alter: 1 }); // シ♭+1 = 導音
    expect(solfegeLabel(doS, parseSpn('C5'))).toBe('ミ♭');
    // ド基準短調では レ–ミ♭ は半音、ミ♭–ファ は全音
    expect(isWholeStepAfter(doS, 1)).toBe(false);
    expect(isWholeStepAfter(doS, 2)).toBe(true);
  });
  it('移動ドで入力 → 実音で保存、切替しても既存実音は不変', () => {
    let s = S.createSession(createProject());
    s = { ...s, history: { ...s.history, present: ok(setKeyFrom(s.history.present, 1, { fifths: 2, mode: 'major' })).project } };
    s = run(s, (x) => S.setSolfege(x, 'movable'), (x) => S.inputDegree(x, 0, 0), (x) => S.inputDegree(x, 2, 0));
    // S の基準音 ラ4 に最も近いレ＝レ5、そこから最も近いファ♯＝ファ♯5
    expect(names(s, 'S')).toEqual(['レ5', 'ファ♯5']);
    s = run(s, (x) => S.setSolfege(x, 'fixed'));
    expect(names(s, 'S')).toEqual(['レ5', 'ファ♯5']);
  });
  it('移動ドの臨時記号は音階音からの補正（ニ長調のミ＝ファ♯ に −1 → ファ本位）', () => {
    let s = S.createSession(createProject());
    s = { ...s, history: { ...s.history, present: ok(setKeyFrom(s.history.present, 1, { fifths: 2, mode: 'major' })).project } };
    s = run(s, (x) => S.setSolfege(x, 'movable'), (x) => S.inputDegree(x, 2, 0), (x) => S.applyAccidentalButton(x, -1));
    expect(names(s, 'S')).toEqual(['ファ4']);
    s = run(s, (x) => S.applyAccidentalButton(x, 0));
    expect(names(s, 'S')).toEqual(['ファ♯4']);
  });
  it('固定ドの派生キーは半音の間（ミ–ファ）では無効', () => {
    const s = S.createSession(createProject());
    expect(S.inputDerived(s, 2, false).message).toMatch(/派生音はありません/);
    const r = S.inputDerived(s, 0, true); // Shift+W = レ♭
    expect(names(r.session, 'S')).toEqual(['レ♭5']); // ラ4 から最寄り
  });
  it('調の変更は小節単位で、入力済みの音を変えない', () => {
    let p = put(createProject({ measures: 3 }), 'S', rat(4), rat(1), 'F4', 'x');
    p = ok(setKeyFrom(p, 2, { fifths: 1, mode: 'major' })).project;
    expect(p.measures[1]!.key).toEqual({ fifths: 1, mode: 'major' });
    const e = p.events['x']!;
    expect(e.kind === 'note' && formatPitch(e.pitch)).toBe('ファ4');
  });
});

describe('T11 範囲のコピー・移動', () => {
  function base(): Project {
    let p = createProject({ measures: 4 });
    p = put(p, 'S', rat(0), rat(1), 'C5', 's1');
    p = put(p, 'S', rat(1), rat(1), 'C5', 's2');
    p = put(p, 'A', rat(0), rat(2), 'E4', 'a1');
    p = ok(addTie(p, 's1', 's2')).project;
    return { ...p, lyrics: [{ verse: 1, noteId: 's1', text: 'あ', syllabic: 'single' }] };
  }
  it('移動はIDを保持し、時間差・声部関係・長さを維持', () => {
    const r = ok(moveEvents(base(), ['s1', 's2', 'a1'], rat(4), 0));
    expect(r.project.events['s1']!.onset).toEqual([4, 1]);
    expect(r.project.events['a1']!.onset).toEqual([4, 1]);
    expect(r.project.events['a1']!.duration).toEqual([2, 1]);
    expect(r.project.ties).toEqual([{ from: 's1', to: 's2' }]);
    expect(r.project.lyrics[0]!.noteId).toBe('s1');
  });
  it('衝突は確認を求め、置換を選べば上書き', () => {
    const p = put(base(), 'S', rat(4), rat(1), 'G5', 'blocker');
    const r = moveEvents(p, ['s1'], rat(4), 0);
    expect(!r.ok && r.error.code).toBe('collision');
    const r2 = ok(moveEvents(p, ['s1'], rat(4), 0, { replace: true }));
    expect(r2.project.events['blocker']).toBeUndefined();
    // 範囲外とのタイは外れる
    expect(r2.project.ties).toEqual([]);
  });
  it('コピーは新しいIDで、範囲内のタイと歌詞を再マップ', () => {
    const p = base();
    const clip = copyRange(p, { laneIds: ['S', 'A'], start: rat(0), end: rat(2) });
    const r = ok(pasteClip(p, clip, 'S', rat(8)));
    expect(r.ids).toHaveLength(3);
    for (const id of r.ids) expect(['s1', 's2', 'a1']).not.toContain(id);
    expect(r.project.ties).toHaveLength(2);
    expect(r.project.lyrics).toHaveLength(2);
    const a = laneEvents(r.project, 'A');
    expect(a.map((e) => e.onset)).toEqual([
      [0, 1],
      [8, 1],
    ]);
  });
  it('範囲外へのタイは切断して報告', () => {
    const clip = copyRange(base(), { laneIds: ['S'], start: rat(0), end: rat(1) });
    expect(clip.cut).toBe(1);
    expect(clip.ties).toEqual([]);
  });
  it('レーンをずらした貼付（S→A）と、レーン不足のエラー', () => {
    const p = base();
    const clip = copyRange(p, { laneIds: ['S'], start: rat(0), end: rat(2) });
    const r = ok(pasteClip(p, clip, 'T', rat(0)));
    expect(laneEvents(r.project, 'T')).toHaveLength(2);
    const two = copyRange(p, { laneIds: ['S', 'A'], start: rat(0), end: rat(2) });
    expect(pasteClip(p, two, 'B', rat(0)).ok).toBe(false);
  });
  it('範囲削除は時間を詰めない', () => {
    const r = ok(deleteRange(base(), { laneIds: ['S'], start: rat(0), end: rat(1) }));
    expect(laneEvents(r.project, 'S').map((e) => e.onset)).toEqual([[1, 1]]);
  });
  it('左端の伸縮：終端固定、衝突は拒否', () => {
    const p = base();
    const r = ok(resizeStart(p, 's2', rat(3, 2)));
    expect(r.project.events['s2']!.duration).toEqual([1, 2]);
    expect(r.project.ties).toEqual([]); // 隣接しなくなったタイは外す
    expect(resizeStart(p, 's2', rat(1, 2)).ok).toBe(false);
  });
});

describe('セッション：範囲選択・コピー・貼付', () => {
  it('範囲選択→コピー→カーソル位置へ貼付→Undo', () => {
    let s = S.createSession(createProject({ measures: 4 }));
    s = run(s, (x) => S.inputPitch(x, parseSpn('C5')), (x) => S.inputPitch(x, parseSpn('D5')));
    s = run(s, (x) => S.setRange(x, S.rangeFrom(x, 'S', rat(0), 'S', rat(2))));
    expect(s.editor.selection).toHaveLength(2);
    s = run(s, S.copySelection, (x) => S.tapBlank(x, 'S', rat(4)), (x) => S.paste(x));
    expect(names(s, 'S')).toEqual(['ド5', 'レ5', 'ド5', 'レ5']);
    // 続けて貼付すると直後に並ぶ
    s = run(s, (x) => S.paste(x));
    expect(laneEvents(s.history.present, 'S').map((e) => e.onset[0])).toEqual([0, 1, 4, 5, 6, 7]);
    s = run(s, S.undo, S.undo);
    expect(names(s, 'S')).toEqual(['ド5', 'レ5']);
  });
  it('ドラッグ移動（1トランザクション）と衝突時の確認', () => {
    let s = S.createSession(createProject({ measures: 2 }));
    s = run(s, (x) => S.inputPitch(x, parseSpn('C5')), (x) => S.inputPitch(x, parseSpn('D5')));
    const id = laneEvents(s.history.present, 'S')[0]!.id;
    s = run(s, (x) => S.tapEvent(x, id));
    expect(S.moveSelection(s, rat(1), 0).confirm).toMatch(/置き換えますか/);
    const before = s.history.past.length;
    s = run(s, (x) => S.moveSelection(x, rat(2), 1));
    expect(s.history.past.length).toBe(before + 1);
    expect(laneEvents(s.history.present, 'A')[0]!.onset).toEqual([2, 1]);
  });
});

describe('再生スケジュール', () => {
  it('タイは1回の発音、重音は同時、ミュート・ソロ', () => {
    let p = createProject({ measures: 2 });
    p = put(p, 'S', rat(0), rat(1), 'C5', 'a');
    p = put(p, 'S', rat(1), rat(1), 'C5', 'b');
    p = put(p, 'A', rat(0), rat(2), 'E4');
    p = ok(addTie(p, 'a', 'b')).project;
    const all = buildPlayNotes(p, 0, undefined);
    expect(all.filter((n) => n.laneId === 'S')).toEqual([{ laneId: 'S', midi: 72, startQ: 0, endQ: 2, gain: 1 }]);
    expect(buildPlayNotes(p, 0, undefined, { muted: new Set(['S']) }).map((n) => n.laneId)).toEqual(['A']);
    expect(buildPlayNotes(p, 0, undefined, { solo: new Set(['S']) }).map((n) => n.laneId)).toEqual(['S']);
    // 途中から再生
    expect(buildPlayNotes(p, 1, undefined)[0]!.startQ).toBe(1);
  });
  it('テンポ変化：四分=60 で4拍、その後 120', () => {
    let p = createProject({ measures: 3 });
    p = { ...p, tempo: 60, measures: [p.measures[0]!, { tempo: 120 }, {}] };
    const map = tempoMap(p);
    expect(qToSec(map, 4)).toBe(4);
    expect(qToSec(map, 6)).toBe(5);
    expect(secToQ(map, 5)).toBe(6);
  });
});
