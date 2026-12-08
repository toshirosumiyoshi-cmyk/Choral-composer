import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { addTie, insertEvent } from '../src/commands/edit';
import { setHarmonyLabel } from '../src/commands/harmony';
import { addLane, removeLane } from '../src/commands/lanes';
import { applyLyrics } from '../src/commands/lyrics';
import { applyLyricsResult, buildLyricsRequest, extractJson } from '../src/commands/lyricsExchange';
import { applyPattern, placeNotes, repeatPrevious } from '../src/commands/piano';
import type { CommandResult } from '../src/commands/result';
import { addDirection, removeDirectionsIn, setMeasureFlags, toggleMark } from '../src/commands/symbols';
import { DEFAULT_CHORD } from '../src/domain/harmony';
import { splitLyrics } from '../src/domain/lyrics';
import { createProject, laneEvents } from '../src/domain/project';
import { formatPitch, midi, parseSpn } from '../src/domain/pitch';
import { rat, type Rational } from '../src/domain/rational';
import type { NoteEvent, Project } from '../src/domain/types';
import { assertValid } from '../src/domain/validate';
import * as S from '../src/editor/session';
import { exportMusicXml } from '../src/musicxml/export';
import { parseNotation, serializeNotation } from '../src/notation/text';
import { buildPlayNotes, playOrder } from '../src/playback/schedule';
import { deserializeProject, serializeProject } from '../src/storage/json';

const HERE = dirname(fileURLToPath(import.meta.url));
const save = (name: string, xml: string) => {
  mkdirSync(join(HERE, 'output'), { recursive: true });
  writeFileSync(join(HERE, 'output', name), xml, 'utf8');
};

function must<T extends object>(r: CommandResult<T>) {
  if (!r.ok) throw new Error(r.error.message);
  assertValid(r.project);
  return r;
}
function put(p: Project, lane: string, onset: Rational, dur: Rational, spn?: string): Project {
  return must(insertEvent(p, { laneId: lane, onset, duration: dur, ...(spn ? { pitch: parseSpn(spn) } : {}) })).project;
}
function melody(p: Project, lane: string, spns: string[], start = 0): Project {
  spns.forEach((x, i) => (p = put(p, lane, rat(start + i), rat(1), x)));
  return p;
}
const ids = (p: Project, lane: string) => laneEvents(p, lane).map((e) => e.id);

// ---------------------------------------------------------------- AI 歌詞 JSON（T18）

describe('外部 AI との歌詞 JSON（T18）', () => {
  const base = () => {
    let p = melody(createProject(), 'S', ['C5', 'D5', 'E5', 'E5']);
    p = must(addTie(p, ids(p, 'S')[2]!, ids(p, 'S')[3]!)).project;
    return { ...p, revision: 7 };
  };
  const result = (p: Project, assignments: unknown[], extra: Record<string, unknown> = {}) => ({
    format: 'choral-composer-lyrics-result',
    schemaVersion: 1,
    projectRevision: p.revision,
    verse: 1,
    assignments,
    ...extra,
  });

  it('依頼 JSON：発音（タイ継続を除く）、位置・長さ（タイ込み）、指示文を含む', () => {
    const p = base();
    const req = buildLyricsRequest(p, { laneIds: ['S'], verse: 1, language: 'ja', sourceText: 'はるの' });
    expect(req.projectRevision).toBe(7);
    expect(req.lanes[0]!.notes.map((n) => n.pitch)).toEqual(['C5', 'D5', 'E5']);
    expect(req.lanes[0]!.notes[2]!.length).toBe('2');
    expect(req.instructions).toContain('extendTo');
  });

  it('正しい結果は取り込める（メリスマ含む）', () => {
    const p = base();
    const [a, b, c] = ids(p, 'S');
    const r = must(applyLyricsResult(p, result(p, [{ noteId: a, text: 'は', syllabic: 'single', extendTo: [b] }, { noteId: c, text: 'る', syllabic: 'single' }])) as CommandResult);
    expect(r.project.lyrics.map((l) => l.text)).toEqual(['は', 'る']);
    expect(r.project.lyrics[0]!.extendTo).toEqual([b]);
  });

  it('古い revision・未知ID・休符・タイ継続・重複・不正なメリスマは拒否し、何も変えない', () => {
    let p = base();
    p = put(p, 'S', rat(4), rat(1)); // 休符
    const [a, b, c, d, rest] = ids(p, 'S');
    const cases: [unknown, string][] = [
      [result(p, [{ noteId: a, text: 'あ', syllabic: 'single' }], { projectRevision: 6 }), 'projectRevision'],
      [result(p, [{ noteId: 'n_unknown', text: 'あ', syllabic: 'single' }]), '未知'],
      [result(p, [{ noteId: rest, text: 'あ', syllabic: 'single' }]), '休符'],
      [result(p, [{ noteId: d, text: 'あ', syllabic: 'single' }]), 'タイ'],
      [result(p, [{ noteId: a, text: 'あ', syllabic: 'single' }, { noteId: a, text: 'い', syllabic: 'single' }]), '重複'],
      [result(p, [{ noteId: a, text: 'あ', syllabic: 'single', extendTo: [c] }]), 'extendTo'],
      [result(p, [{ noteId: a, text: 'あ', syllabic: 'single', extendTo: [b] }, { noteId: b, text: 'い', syllabic: 'single' }]), '重複'],
      [result(p, [{ noteId: a, text: 'あ', syllabic: 'weird' }]), 'syllabic'],
    ];
    for (const [raw, word] of cases) {
      const r = applyLyricsResult(p, raw);
      expect(r.ok, word).toBe(false);
      if (!r.ok && 'errors' in r) expect(r.errors.join('\n')).toContain(word);
    }
  });

  it('既存の歌詞を変える場合は確認を求める', () => {
    let p = base();
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p, 'S')[0]! }, splitLyrics('か'))).project;
    const r = applyLyricsResult(p, result(p, [{ noteId: ids(p, 'S')[0]!, text: 'あ', syllabic: 'single' }]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.needsConfirmation).toBe(true);
    expect(applyLyricsResult(p, result(p, [{ noteId: ids(p, 'S')[0]!, text: 'あ', syllabic: 'single' }]), { force: true }).ok).toBe(true);
  });

  it('AI の返答から JSON を取り出せる（コードブロック付きでも）', () => {
    expect(extractJson('はい\n```json\n{"a":1}\n```\n以上')).toEqual({ a: 1 });
  });
});

// ---------------------------------------------------------------- 声部の追加（divisi・独立voice）

describe('divisi・独立 voice', () => {
  it('S に S.2 を足すと同じパートの voice 2。音のない小節は出力しない（空欄扱いにしない）', () => {
    let p = createProject({ measures: 2 });
    p = must(addLane(p, 'S')).project;
    expect(p.lanes.map((l) => l.id)).toEqual(['S', 'S.2', 'A', 'T', 'B']);
    const s2 = p.lanes.find((l) => l.id === 'S.2')!;
    expect([s2.partId, s2.voice]).toEqual(['P_S', 2]);
    p = melody(p, 'S', ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6']);
    for (const l of ['A', 'T', 'B']) p = melody(p, l, Array<string>(8).fill(l === 'B' ? 'C3' : l === 'T' ? 'C4' : 'G4'));
    // 第2小節の前半だけ divisi
    p = put(p, 'S.2', rat(4), rat(2), 'A4');
    const { xml } = exportMusicXml(p, { fillBlanks: false, date: '2026-12-08' });
    const part = xml.slice(xml.indexOf('<part id="P_S">'), xml.indexOf('</part>', xml.indexOf('<part id="P_S">')));
    const m1 = part.slice(part.indexOf('<measure number="1"'), part.indexOf('<measure number="2"'));
    const m2 = part.slice(part.indexOf('<measure number="2"'));
    expect(m1).not.toContain('<voice>2</voice>');
    expect(m1).not.toContain('<backup>');
    expect(m2).toContain('<backup><duration>');
    expect(m2).toContain('<forward><duration>');
    save('divisi.musicxml', xml);
  });

  it('ピアノの独立 voice（右手2）は voice 2、左手2 は voice 6', () => {
    let p = createProject({ piano: true });
    p = must(addLane(p, 'PR')).project;
    p = must(addLane(p, 'PL')).project;
    expect(p.lanes.find((l) => l.id === 'PR.2')!.voice).toBe(2);
    expect(p.lanes.find((l) => l.id === 'PL.2')!.voice).toBe(6);
  });

  it('主レーンは削除できず、追加レーンは確認のうえ音ごと削除', () => {
    let p = must(addLane(createProject(), 'A')).project;
    p = put(p, 'A.2', rat(0), rat(1), 'E4');
    expect(removeLane(p, 'A').ok).toBe(false);
    const r = removeLane(p, 'A.2');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.needsConfirmation).toBe(true);
    const f = must(removeLane(p, 'A.2', { force: true }));
    expect(Object.values(f.project.events)).toHaveLength(0);
  });

  it('テキスト記法で divisi の声部を往復できる', () => {
    let p = must(addLane(createProject(), 'S')).project;
    p = put(p, 'S', rat(0), rat(4), 'C5');
    p = put(p, 'S.2', rat(0), rat(4), 'A4');
    const back = parseNotation(serializeNotation(p).text).project;
    expect(back.lanes.some((l) => l.id === 'S.2')).toBe(true);
    expect(laneEvents(back, 'S.2').map((e) => (e as NoteEvent).pitch)).toEqual([parseSpn('A4')]);
  });
});

// ---------------------------------------------------------------- ピアノ

describe('ピアノの重音・複製・伴奏パターン', () => {
  it('重音は同じ chordGroupId で、MusicXML の chord になる', () => {
    let p = createProject({ piano: true });
    p = must(placeNotes(p, { laneId: 'PR', time: rat(0), duration: rat(2), pitches: [parseSpn('G4'), parseSpn('C4'), parseSpn('E4'), parseSpn('C4')] })).project;
    const evs = laneEvents(p, 'PR') as NoteEvent[];
    expect(evs).toHaveLength(3);
    expect(new Set(evs.map((e) => e.chordGroupId)).size).toBe(1);
    const xml = exportMusicXml(p, { fillBlanks: true }).xml;
    expect(xml.match(/<chord\/>/g)).toHaveLength(2);
  });

  it('前の和音を複製（音高のみ・今の音価／完全複製）', () => {
    let p = createProject({ piano: true });
    p = must(placeNotes(p, { laneId: 'PR', time: rat(0), duration: rat(2), pitches: [parseSpn('C4'), parseSpn('E4')] })).project;
    const r1 = must(repeatPrevious(p, 'PR', rat(2), rat(1)));
    expect(laneEvents(r1.project, 'PR').filter((e) => e.onset[0] === 2).map((e) => e.duration)).toEqual([rat(1), rat(1)]);
    const r2 = must(repeatPrevious(p, 'PR', rat(2), undefined));
    expect(r2.duration).toEqual(rat(2));
  });

  it('伴奏パターン：和声ラベルの和音から刻み＋バス、既存音は確認', () => {
    let p = createProject({ piano: true });
    p = must(setHarmonyLabel(p, rat(0), 'Ⅰ', DEFAULT_CHORD)).project;
    p = must(setHarmonyLabel(p, rat(2), 'Ⅴ', { ...DEFAULT_CHORD, degree: 5 })).project;
    const r = must(applyPattern(p, { start: rat(0), end: rat(4), pattern: 'block', unit: rat(1) }));
    expect(r.fromLabels).toBe(2);
    const rh = (laneEvents(r.project, 'PR') as NoteEvent[]).sort((a, b) => a.onset[0] - b.onset[0] || midi(a.pitch) - midi(b.pitch));
    expect(rh.filter((e) => e.onset[0] === 0).map((e) => formatPitch(e.pitch))).toEqual(['ド4', 'ミ4', 'ソ4']);
    expect(rh.filter((e) => e.onset[0] === 2).map((e) => formatPitch(e.pitch))).toEqual(['レ4', 'ソ4', 'シ4']); // C4 から上の密集配置
    const lh = laneEvents(r.project, 'PL') as NoteEvent[];
    expect(lh.map((e) => formatPitch(e.pitch))).toEqual(['ド3', 'ソ2']);
    // 2回目は置き換えの確認
    const again = applyPattern(r.project, { start: rat(0), end: rat(4), pattern: 'arpeggio', unit: rat(1, 2) });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.needsConfirmation).toBe(true);
  });

  it('伴奏パターン：ラベルがなければ四声の音から（アルベルティ・ワルツ）', () => {
    let p = createProject({ piano: true, measures: 1 });
    p = put(p, 'S', rat(0), rat(4), 'E5');
    p = put(p, 'A', rat(0), rat(4), 'C5');
    p = put(p, 'T', rat(0), rat(4), 'G4');
    p = put(p, 'B', rat(0), rat(4), 'C3');
    const r = must(applyPattern(p, { start: rat(0), end: rat(4), pattern: 'alberti', unit: rat(1, 2) }));
    expect(r.fromVoices).toBe(1);
    const lh = laneEvents(r.project, 'PL') as NoteEvent[];
    expect(lh.slice(0, 4).map((e) => formatPitch(e.pitch))).toEqual(['ド3', 'ソ3', 'ミ3', 'ソ3']);
    expect(laneEvents(r.project, 'PR')).toHaveLength(0);
    let q = createProject({ piano: true, measures: 1 });
    q = { ...q, measures: [{ ...q.measures[0]!, meter: { beats: 3, beatType: 4 } }] };
    q = must(setHarmonyLabel(q, rat(0), 'Ⅰ', DEFAULT_CHORD)).project;
    const w = must(applyPattern(q, { start: rat(0), end: rat(3), pattern: 'waltz', unit: rat(1) }));
    const lhw = laneEvents(w.project, 'PL').map((e) => e.kind);
    expect(lhw).toEqual(['note', 'rest', 'rest']);
  });
});

// ---------------------------------------------------------------- 演奏記号・構造

describe('演奏記号・曲構造', () => {
  const four = () => {
    let p = createProject({ measures: 4 });
    for (const l of ['S', 'A', 'T', 'B']) for (let m = 0; m < 4; m++) p = put(p, l, rat(m * 4), rat(4), l === 'B' ? 'C3' : l === 'T' ? 'E3' : l === 'A' ? 'G4' : 'C5');
    return p;
  };

  it('記号の付け外し・強弱・松葉・文字・ペダル・セーニョ・コーダを MusicXML に出す', () => {
    let p = createProject({ piano: true, measures: 2 });
    p = melody(p, 'S', ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6']);
    p = must(placeNotes(p, { laneId: 'PR', time: rat(0), duration: rat(4), pitches: [parseSpn('C4'), parseSpn('E4')] })).project;
    const [s0, s1, s2, s3] = ids(p, 'S');
    p = must(toggleMark(p, [s0!], 'trill')).project;
    p = must(toggleMark(p, [s1!], 'caesura')).project;
    p = must(toggleMark(p, [s2!, s3!], 'staccato')).project;
    p = must(toggleMark(p, [s2!, s3!], 'staccato')).project; // 両方に付いていれば外す
    expect((p.events[s2!] as NoteEvent).marks).toBeUndefined();
    p = must(toggleMark(p, [ids(p, 'PR')[0]!], 'arpeggio')).project;
    p = must(addDirection(p, { time: rat(0), target: 'all', kind: 'dynamic', value: 'p' })).project;
    p = must(addDirection(p, { time: rat(0), end: rat(6), target: 'all', kind: 'wedge', value: 'crescendo' })).project;
    p = must(addDirection(p, { time: rat(1), target: 'all', kind: 'words', value: 'dolce' })).project;
    p = must(addDirection(p, { time: rat(0), end: rat(4), target: 'PR', kind: 'pedal', value: '' })).project;
    p = must(addDirection(p, { time: rat(4), target: 'all', kind: 'segno', value: '' })).project;
    p = must(addDirection(p, { time: rat(7), target: 'all', kind: 'words', value: 'D.S. al Fine' })).project;
    expect(addDirection(p, { time: rat(0), target: 'all', kind: 'wedge', value: 'crescendo' }).ok).toBe(false); // 範囲が必要
    p = must(setMeasureFlags(p, 1, { repeatStart: true, rehearsal: 'A' })).project;
    p = must(setMeasureFlags(p, 2, { repeatEnd: 3 })).project;
    const { xml } = exportMusicXml(p, { fillBlanks: true, date: '2026-12-08' });
    save('symbols.musicxml', xml);
    for (const s of [
      '<ornaments><trill-mark/></ornaments>',
      '<caesura/>',
      '<arpeggiate/>',
      '<wedge type="crescendo" number="1"/>',
      '<wedge type="stop" number="1"/>',
      '<words>dolce</words>',
      '<pedal type="start" line="yes"/>',
      '<pedal type="stop" line="yes"/>',
      '<segno/>',
      '<sound dalsegno="segno"/>',
      '<repeat direction="forward"/>',
      '<repeat direction="backward" times="3"/>',
      '<rehearsal>A</rehearsal>',
    ])
      expect(xml, s).toContain(s);
    // 松葉は全パート、文字（all）は最上段のみ
    expect(xml.match(/<wedge type="crescendo"/g)!.length).toBe(5);
    expect(xml.match(/<words>dolce<\/words>/g)!.length).toBe(1);
    // ペダルはピアノのみ
    expect(xml.match(/<pedal type="start"/g)!.length).toBe(1);
    // 外す
    expect(must(removeDirectionsIn(p, rat(0), rat(1))).project.directions.some((d) => d.kind === 'dynamic')).toBe(false);
  });

  it('番括弧：1番は反復で stop、2番は discontinue', () => {
    let p = four();
    p = must(setMeasureFlags(p, 2, { ending: '1', repeatEnd: 2 })).project;
    p = must(setMeasureFlags(p, 3, { ending: '2' })).project;
    const xml = exportMusicXml(p, { date: '2026-12-08' }).xml;
    expect(xml).toContain('<ending number="1" type="start">1.</ending>');
    expect(xml).toContain('<ending number="1" type="stop"/>');
    expect(xml).toContain('<ending number="2" type="discontinue"/>');
    save('endings.musicxml', xml);
    // 再生順：1 2 1 3 4
    const order = playOrder(p).map((s) => [s.from, s.to]);
    expect(order).toEqual([[0, 8], [0, 4], [8, 16]]);
  });

  it('D.C. al Fine と D.S. al Coda の再生順', () => {
    let p = four();
    p = must(addDirection(p, { time: rat(4), target: 'all', kind: 'words', value: 'Fine' })).project;
    p = must(addDirection(p, { time: rat(15), target: 'all', kind: 'words', value: 'D.C. al Fine' })).project;
    expect(playOrder(p).map((s) => [s.from, s.to])).toEqual([[0, 16], [0, 8]]);
    let q = four();
    q = must(addDirection(q, { time: rat(4), target: 'all', kind: 'segno', value: '' })).project;
    q = must(addDirection(q, { time: rat(7), target: 'all', kind: 'words', value: 'To Coda' })).project;
    q = must(addDirection(q, { time: rat(12), target: 'all', kind: 'coda', value: '' })).project;
    q = must(addDirection(q, { time: rat(11), target: 'all', kind: 'words', value: 'D.S. al Coda' })).project;
    // 1 2 3 → D.S. → 2（To Coda）→ 4
    expect(playOrder(q).map((s) => [s.from, s.to])).toEqual([[0, 12], [4, 8], [12, 16]]);
  });

  it('強弱は再生の音量に反映（sfz はその音だけ）', () => {
    let p = melody(createProject(), 'S', ['C5', 'D5', 'E5']);
    p = must(addDirection(p, { time: rat(0), target: 'all', kind: 'dynamic', value: 'pp' })).project;
    p = must(addDirection(p, { time: rat(1), target: 'S', kind: 'dynamic', value: 'sfz' })).project;
    const g = buildPlayNotes(p, 0, undefined).map((n) => Math.round(n.gain * 100) / 100);
    expect(g[0]).toBe(0.45);
    expect(g[1]!).toBeGreaterThan(1);
    expect(g[2]).toBe(0.45);
  });

  it('テキスト記法で記号・構造を往復できる（小節をまたぐ松葉 m+）', () => {
    let p = four();
    p = must(addDirection(p, { time: rat(2), end: rat(9), target: 'all', kind: 'wedge', value: 'diminuendo' })).project;
    p = must(addDirection(p, { time: rat(0), target: 'all', kind: 'words', value: 'rit.' })).project;
    p = must(addDirection(p, { time: rat(4), target: 'all', kind: 'coda', value: '' })).project;
    p = must(setMeasureFlags(p, 2, { repeatStart: true })).project;
    p = must(setMeasureFlags(p, 3, { repeatEnd: 2, ending: '1' })).project;
    const text = serializeNotation(p).text;
    expect(text).toContain('@span 2 m3+1 all diminuendo');
    const back = parseNotation(text);
    expect(back.warnings).toEqual([]);
    const strip = (q: Project) => q.directions.map((d) => [d.kind, d.value, d.time, d.end ?? null, d.target]);
    expect(strip(back.project)).toEqual(strip(p));
    expect(back.project.measures.map((m) => [m.repeatStart ?? false, m.repeatEnd ?? 0, m.ending ?? ''])).toEqual(
      p.measures.map((m) => [m.repeatStart ?? false, m.repeatEnd ?? 0, m.ending ?? '']),
    );
  });

  it('schema 2 → 3 の移行と、JSON 往復', () => {
    const p = createProject();
    const text = JSON.stringify({ format: 'choral-composer', schemaVersion: 2, savedAt: '', project: { ...p, schemaVersion: 2 } });
    expect(deserializeProject(text).schemaVersion).toBe(3);
    let q = four();
    q = must(setMeasureFlags(q, 1, { ending: '1,2' })).project;
    expect(deserializeProject(serializeProject(q)).measures[0]!.ending).toBe('1,2');
  });
});

// ---------------------------------------------------------------- セッション

describe('セッション：重音モード・複製・声部・記号', () => {
  it('重音モード：音名で集めて（再押しで外す）「配置」で確定し進む', () => {
    let s = S.createSession(createProject({ piano: true }));
    s = S.tapBlank(s, 'PR', rat(0)).session;
    s = S.setStack(s, true).session;
    for (const x of ['C4', 'E4', 'G4', 'E4', 'C5']) s = S.inputPitch(s, parseSpn(x)).session;
    expect(s.editor.stackPitches.map(formatPitch)).toEqual(['ド4', 'ソ4', 'ド5']);
    s = S.placeStack(s).session;
    expect(laneEvents(s.history.present, 'PR')).toHaveLength(3);
    expect(s.editor.cursor!.time).toEqual(rat(1));
    s = S.repeatPreviousHere(s, false).session;
    expect(laneEvents(s.history.present, 'PR')).toHaveLength(6);
  });

  it('声部の追加・削除と、範囲への松葉', () => {
    let s = S.createSession(melody(createProject(), 'S', ['C5', 'D5', 'E5', 'F5']));
    s = S.setTargetLane(s, 'S').session;
    s = S.addLaneHere(s).session;
    expect(s.editor.targetLaneId).toBe('S.2');
    s = S.removeLaneHere(s).session;
    expect(s.history.present.lanes.some((l) => l.id === 'S.2')).toBe(false);
    s = S.setRange(s, S.rangeFrom(s, 'S', rat(0), 'S', rat(3))).session;
    s = S.addSpanHere(s, 'wedge', 'crescendo', 'all').session;
    expect(s.history.present.directions[0]).toMatchObject({ kind: 'wedge', end: rat(3) });
  });
});
