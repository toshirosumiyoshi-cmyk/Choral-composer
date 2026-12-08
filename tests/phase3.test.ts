import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { addSlur, insertEvent, removeSlursTouching, resizeEvent, setMeterFrom, splitEvent } from '../src/commands/edit';
import { placeChord, setHarmonyLabel } from '../src/commands/harmony';
import { copyRange, moveEvents, pasteClip } from '../src/commands/range';
import type { CommandResult } from '../src/commands/result';
import { makeTuplet, removeTuplet } from '../src/commands/tuplet';
import { chordLabel, chordTones, DEFAULT_CHORD } from '../src/domain/harmony';
import { checkHarmony } from '../src/domain/harmonyCheck';
import { computeMeasures } from '../src/domain/measures';
import { createProject, laneEvents } from '../src/domain/project';
import { formatPitch, parseSpn, type Pitch } from '../src/domain/pitch';
import { add, eq, rat, type Rational } from '../src/domain/rational';
import type { ChordSpec, MusicEvent, Project } from '../src/domain/types';
import { assertValid } from '../src/domain/validate';
import { DEFAULT_RANGES, voice } from '../src/domain/voicing';
import { exportMusicXml } from '../src/musicxml/export';
import { NotationParseError, parseNotation, serializeNotation } from '../src/notation/text';
import { deserializeProject } from '../src/storage/json';
import { morningFixture } from './fixtures/morning';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'output');
const save = (name: string, xml: string) => {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, name), xml, 'utf8');
};

function must<T extends object>(r: CommandResult<T>) {
  if (!r.ok) throw new Error(r.error.message);
  assertValid(r.project);
  return r;
}

function put(p: Project, lane: string, onset: Rational, dur: Rational, spn?: string): Project {
  return must(insertEvent(p, { laneId: lane, onset, duration: dur, ...(spn ? { pitch: parseSpn(spn) } : {}) })).project;
}

const names = (p: Project, lane: string) =>
  laneEvents(p, lane).map((e) => (e.kind === 'note' ? formatPitch(e.pitch) : 'r') + '@' + e.onset.join('/') + '+' + e.duration.join('/'));

// ---------------------------------------------------------------- 連符

describe('連符', () => {
  it('1拍の音を三連符にする：同じ音高の3音、歌詞は最初に残る（T10）', () => {
    let p = put(createProject(), 'S', rat(0), rat(1), 'C5');
    const id = laneEvents(p, 'S')[0]!.id;
    p = { ...p, lyrics: [{ verse: 1, noteId: id, text: 'あ', syllabic: 'single' }] };
    const r = must(makeTuplet(p, { laneId: 'S', onset: rat(0), duration: rat(1), actual: 3, normal: 2 }));
    const evs = laneEvents(r.project, 'S');
    expect(evs.map((e) => e.duration)).toEqual([rat(1, 3), rat(1, 3), rat(1, 3)]);
    expect(evs[0]!.id).toBe(id);
    expect(r.project.lyrics[0]!.noteId).toBe(id);
    // 合計は厳密に1拍
    expect(evs.reduce<Rational>((s, e) => add(s, e.duration), rat(0))).toEqual(rat(1));
  });

  it('空欄の連符枠に入力すると枠の音になる。はみ出しは拒否', () => {
    let p = createProject();
    p = must(makeTuplet(p, { laneId: 'S', onset: rat(0), duration: rat(1), actual: 3, normal: 2 })).project;
    p = put(p, 'S', rat(0), rat(1, 3), 'C5');
    expect(laneEvents(p, 'S')[0]!.tupletIds).toHaveLength(1);
    const bad = insertEvent(p, { laneId: 'S', onset: rat(2, 3), duration: rat(1), pitch: parseSpn('D5') });
    expect(bad.ok).toBe(false);
  });

  it('5連符（5:4、16分×5 = 1拍）と XML の time-modification', () => {
    let p = createProject();
    p = must(makeTuplet(p, { laneId: 'S', onset: rat(0), duration: rat(1), actual: 5, normal: 4 })).project;
    for (let i = 0; i < 5; i++) p = put(p, 'S', rat(i, 5), rat(1, 5), 'C5');
    p = put(p, 'S', rat(1), rat(3), 'D5');
    const { xml, divisions } = exportMusicXml(p, { fillBlanks: true, date: '2026-12-08' });
    expect(divisions % 5).toBe(0);
    expect(xml.match(/<actual-notes>5<\/actual-notes><normal-notes>4<\/normal-notes><normal-type>16th<\/normal-type>/g)).toHaveLength(5);
    expect(xml).toContain('<tuplet type="start" bracket="yes" show-number="actual"/>');
    expect(xml.match(/<tuplet type="stop"\/>/g)).toHaveLength(1);
    expect(xml.match(/<type>16th<\/type>/g)).toHaveLength(5);
  });

  it('連符の中の空欄は連符の休符で出力', () => {
    let p = createProject();
    p = must(makeTuplet(p, { laneId: 'S', onset: rat(0), duration: rat(1), actual: 3, normal: 2 })).project;
    p = put(p, 'S', rat(0), rat(1, 3), 'C5');
    p = put(p, 'S', rat(1), rat(3), 'D5');
    const { xml } = exportMusicXml(p, { fillBlanks: true, date: '2026-12-08' });
    expect(xml).toMatch(/<rest\/><duration>\d+<\/duration><voice>1<\/voice><type>quarter<\/type><time-modification>/);
  });

  it('連符の中の音は分割・伸縮できない。解除で1音に戻る', () => {
    let p = put(createProject(), 'S', rat(0), rat(1), 'C5');
    p = must(makeTuplet(p, { laneId: 'S', onset: rat(0), duration: rat(1), actual: 3, normal: 2 })).project;
    const [a] = laneEvents(p, 'S');
    expect(splitEvent(p, a!.id, rat(1, 6)).ok).toBe(false);
    expect(resizeEvent(p, a!.id, rat(1, 2)).ok).toBe(false);
    const r = must(removeTuplet(p, p.tuplets[0]!.id));
    expect(names(r.project, 'S')).toEqual(['ド5@0/1+1/1']);
    expect(r.project.tuplets).toHaveLength(0);
  });

  it('連符の移動は全部の音を選んだときだけ。コピーは枠ごと新ID', () => {
    let p = put(createProject(), 'S', rat(0), rat(1), 'C5');
    p = must(makeTuplet(p, { laneId: 'S', onset: rat(0), duration: rat(1), actual: 3, normal: 2 })).project;
    const ids = laneEvents(p, 'S').map((e) => e.id);
    expect(moveEvents(p, [ids[0]!], rat(1), 0).ok).toBe(false);
    const moved = must(moveEvents(p, ids, rat(1), 1)).project;
    expect(moved.tuplets[0]!.laneId).toBe('A');
    expect(moved.tuplets[0]!.onset).toEqual(rat(1));
    const clip = copyRange(p, { laneIds: ['S'], start: rat(0), end: rat(1) });
    const pasted = must(pasteClip(p, clip, 'S', rat(2))).project;
    expect(pasted.tuplets).toHaveLength(2);
    expect(new Set(pasted.tuplets.map((t) => t.id)).size).toBe(2);
  });

  it('記譜できない比率・小節またぎ・入れ子は拒否', () => {
    const p = createProject();
    expect(makeTuplet(p, { laneId: 'S', onset: rat(3), duration: rat(2), actual: 3, normal: 2 }).ok).toBe(false);
    const q = must(makeTuplet(p, { laneId: 'S', onset: rat(0), duration: rat(2), actual: 3, normal: 2 })).project;
    expect(makeTuplet(q, { laneId: 'S', onset: rat(0), duration: rat(1), actual: 3, normal: 2 }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------- 拍子変更

describe('拍子変更（T14）', () => {
  it('4/4→3/4：音は消さず、小節線をまたぐ音があれば確認', () => {
    let p = createProject({ measures: 2 });
    p = put(p, 'S', rat(0), rat(4), 'C5');
    p = put(p, 'S', rat(4), rat(4), 'D5');
    const r = setMeterFrom(p, 1, { beats: 3, beatType: 4 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.needsConfirmation).toBe(true);
    const f = must(setMeterFrom(p, 1, { beats: 3, beatType: 4 }, { force: true }));
    expect(f.crossing).toBe(2);
    expect(names(f.project, 'S')).toEqual(names(p, 'S'));
    // 8拍の音が 3/4 で収まるよう小節が足される
    expect(computeMeasures(f.project).length).toBe(3);
    const { xml } = exportMusicXml(f.project, { fillBlanks: true, date: '2026-12-08' });
    expect(xml).toContain('<beats>3</beats>');
  });

  it('連符が小節線をまたぐ変更は拒否', () => {
    let p = createProject({ measures: 2 });
    p = must(makeTuplet(p, { laneId: 'S', onset: rat(2), duration: rat(2), actual: 3, normal: 2 })).project;
    expect(setMeterFrom(p, 1, { beats: 3, beatType: 4 }, { force: true }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------- スラー

describe('スラー（T08）', () => {
  it('付ける・重なりは拒否・外す', () => {
    let p = createProject();
    for (let i = 0; i < 4; i++) p = put(p, 'S', rat(i), rat(1), ['C5', 'D5', 'E5', 'F5'][i]);
    const ids = laneEvents(p, 'S').map((e) => e.id);
    p = must(addSlur(p, ids[0]!, ids[2]!)).project;
    expect(addSlur(p, ids[1]!, ids[3]!).ok).toBe(false);
    const { xml } = exportMusicXml(p, { fillBlanks: true, date: '2026-12-08' });
    expect(xml).toContain('<slur type="start" number="1"/>');
    p = must(removeSlursTouching(p, [ids[1]!])).project;
    expect(p.slurs).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- 和音

const spec = (over: Partial<ChordSpec>): ChordSpec => ({ ...DEFAULT_CHORD, ...over });
const tonesText = (k: { fifths: number; mode: 'major' | 'minor' }, s: ChordSpec) =>
  chordTones(k, s)!.map((t) => `${t.step}${['bb', 'b', '', '#', '##'][t.alter + 2]}`).join(' ');

describe('和音の構成音とラベル', () => {
  const C = { fifths: 0, mode: 'major' as const };
  const a = { fifths: 0, mode: 'minor' as const };
  it('長調の全音階和音', () => {
    expect(tonesText(C, spec({ degree: 1 }))).toBe('C E G');
    expect(tonesText(C, spec({ degree: 7 }))).toBe('B D F');
    expect(tonesText(C, spec({ degree: 5, seventh: true }))).toBe('G B D F');
  });
  it('短調：自然短音階が基本、和音種の指定で導音（イ短調のⅤ＝ミ・ソ♯・シ）', () => {
    expect(tonesText(a, spec({ degree: 5 }))).toBe('E G B');
    expect(tonesText(a, spec({ degree: 5, triad: 'major' }))).toBe('E G# B');
    expect(tonesText(a, spec({ degree: 7, seventh: true, seventhQuality: 'diminished7' }))).toBe('G# B D F');
  });
  it('副属和音と借用', () => {
    expect(tonesText(C, spec({ degree: 5, seventh: true, seventhQuality: 'dominant', appliedTo: 5 }))).toBe('D F# A C');
    expect(tonesText(C, spec({ degree: 5, triad: 'major', appliedTo: 2 }))).toBe('A C# E');
    expect(tonesText(C, spec({ degree: 4, borrowed: true }))).toBe('F Ab C');
  });
  it('ラベル', () => {
    expect(chordLabel(spec({ degree: 5, seventh: true }))).toBe('Ⅴ₇');
    expect(chordLabel(spec({ degree: 1, inversion: 2 }))).toBe('Ⅰ²');
    expect(chordLabel(spec({ degree: 5, appliedTo: 5 }))).toBe('Ⅴ/Ⅴ');
    expect(chordLabel(spec({ degree: 4, borrowed: true }))).toBe('○Ⅳ');
  });
});

describe('四声配置（決定的）', () => {
  const C = { fifths: 0, mode: 'major' as const };
  const ranges = [DEFAULT_RANGES.S, DEFAULT_RANGES.A, DEFAULT_RANGES.T, DEFAULT_RANGES.B] as const;
  it('Ⅰの基本形：全構成音・声域内・交差なし・同じ入力なら同じ結果', () => {
    const tones = chordTones(C, DEFAULT_CHORD)!;
    const v1 = voice({ tones, bassMember: 0, ranges, previous: [null, null, null, null] });
    const v2 = voice({ tones, bassMember: 0, ranges, previous: [null, null, null, null] });
    expect(v1.map((v) => v.pitches)).toEqual(v2.map((v) => v.pitches));
    const best = v1[0]!;
    expect(new Set(best.members)).toEqual(new Set([0, 1, 2]));
    expect(best.pitches[3]!.step).toBe('C');
    const m = best.pitches.map((p) => (p ? parseSpnMidi(p) : 0));
    expect(m[0]! >= m[1]! && m[1]! >= m[2]! && m[2]! >= m[3]!).toBe(true);
  });
  it('Ⅰ→Ⅴ：最上位の候補は直前からの連続5度・8度を含まない', () => {
    const prev: Pitch[] = ['G4', 'E4', 'C4', 'C3'].map(parseSpn);
    const tones = chordTones(C, spec({ degree: 5 }))!;
    const best = voice({ tones, bassMember: 0, ranges, previous: [prev[0]!, prev[1]!, prev[2]!, prev[3]!] })[0]!;
    expect(best.notes.filter((n) => n.startsWith('連続'))).toEqual([]);
    expect(best.pitches[3]!.step).toBe('G');
  });
});

function parseSpnMidi(p: Pitch): number {
  const semis: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  return (p.octave + 1) * 12 + semis[p.step]! + p.alter;
}

describe('和音の配置と和声警告（T09）', () => {
  it('4声へ一括配置・ラベル付き・衝突は確認', () => {
    let p = createProject();
    const pitches = ['E5', 'G4', 'C4', 'C3'].map(parseSpn);
    const r = must(placeChord(p, { time: rat(0), duration: rat(1), laneIds: ['S', 'A', 'T', 'B'], pitches, label: { text: 'Ⅰ', chord: DEFAULT_CHORD } }));
    p = r.project;
    expect(['S', 'A', 'T', 'B'].map((l) => laneEvents(p, l).length)).toEqual([1, 1, 1, 1]);
    expect(p.harmonies[0]!.label).toBe('Ⅰ');
    const again = placeChord(p, { time: rat(0), duration: rat(1), laneIds: ['S', 'A', 'T', 'B'], pitches });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.needsConfirmation).toBe(true);
    expect(must(placeChord(p, { time: rat(0), duration: rat(1), laneIds: ['S', 'A', 'T', 'B'], pitches }, { replace: true })).project.harmonies).toHaveLength(1);
  });

  const chord = (p: Project, t: number, spns: string[]) =>
    must(placeChord(p, { time: rat(t), duration: rat(1), laneIds: ['S', 'A', 'T', 'B'], pitches: spns.map((s) => (s === 'r' ? null : parseSpn(s))) })).project;

  it('連続5度・連続8度・反行・並達・交差・導音重複', () => {
    let p = createProject();
    p = chord(p, 0, ['G4', 'E4', 'C4', 'C3']); // Ⅰ
    p = chord(p, 1, ['A4', 'F4', 'D4', 'D3']); // 平行移動 → S-T 8度? T-B 8度, A-B? S-A 3度
    const w = checkHarmony(p, ['S', 'A', 'T', 'B']);
    expect(w.some((x) => x.rule === 'parallel8' && x.message.includes('T-B'))).toBe(true);
    expect(w.some((x) => x.rule === 'parallel5' && x.message.includes('S-T'))).toBe(true);

    let q = createProject();
    q = chord(q, 0, ['C5', 'E4', 'G3', 'C3']);
    q = chord(q, 1, ['G4', 'D4', 'B3', 'G3']); // S 下行、B 上行：C5/C3 → G4/G3 反行8度
    expect(checkHarmony(q, ['S', 'A', 'T', 'B']).some((x) => x.rule === 'contrary8')).toBe(true);

    let h = createProject();
    h = chord(h, 0, ['E5', 'G4', 'C4', 'C3']);
    h = chord(h, 1, ['C5', 'E4', 'G3', 'F2']); // 外声 同方向で8度へ、S 跳躍（E5→C5）
    expect(checkHarmony(h, ['S', 'A', 'T', 'B']).some((x) => x.rule === 'hidden')).toBe(true);

    let x = createProject();
    x = chord(x, 0, ['G4', 'B4', 'D4', 'G2']);
    const wx = checkHarmony(x, ['S', 'A', 'T', 'B']);
    expect(wx.some((y) => y.rule === 'crossing')).toBe(true);

    let lt = createProject();
    lt = chord(lt, 0, ['B4', 'D4', 'B3', 'G2']);
    expect(checkHarmony(lt, ['S', 'A', 'T', 'B']).some((y) => y.rule === 'leading')).toBe(true);
  });

  it('誤警告しない：保持音と同音反復、正しい Ⅰ→Ⅴ→Ⅰ', () => {
    let p = createProject();
    p = chord(p, 0, ['E5', 'G4', 'C4', 'C3']);
    p = chord(p, 1, ['D5', 'G4', 'B3', 'G2']);
    p = chord(p, 2, ['C5', 'G4', 'C4', 'C3']);
    const w = checkHarmony(p, ['S', 'A', 'T', 'B']).filter((x) => x.rule !== 'range');
    expect(w).toEqual([]);
  });

  it('和声ラベルとの不一致', () => {
    let p = createProject();
    p = chord(p, 0, ['E5', 'G4', 'C4', 'D3']);
    p = must(setHarmonyLabel(p, rat(0), 'Ⅰ', DEFAULT_CHORD)).project;
    const w = checkHarmony(p, ['S', 'A', 'T', 'B']);
    expect(w.some((x) => x.rule === 'label' && x.message.includes('レ3'))).toBe(true);
  });
});

// ---------------------------------------------------------------- テキスト記法

const ASA = readFileSync(join(HERE, 'fixtures', 'asanohikari.txt'), 'utf8');

/** ID に依存しない比較用の要約。 */
function signature(p: Project) {
  const ev = (e: MusicEvent) => `${e.laneId}@${e.onset.join('/')}+${e.duration.join('/')}:${e.kind === 'note' ? formatPitch(e.pitch) + (e.marks?.join(',') ?? '') : 'r'}${e.tupletIds ? 'T' : ''}`;
  const evs = Object.values(p.events).map(ev).sort();
  const byId = (id: string) => ev(p.events[id]!);
  return {
    measures: computeMeasures(p).map((m) => `${m.meter.beats}/${m.meter.beatType} ${m.key.fifths}${m.key.mode} ${m.rehearsal ?? ''} ${m.tempo ?? ''}`),
    evs,
    ties: p.ties.map((t) => `${byId(t.from)}~${byId(t.to)}`).sort(),
    slurs: p.slurs.map((s) => `${byId(s.start)}(${byId(s.end)}`).sort(),
    lyrics: p.lyrics.map((l) => `${l.verse}:${byId(l.noteId)}=${l.text}/${l.syllabic}>${(l.extendTo ?? []).map(byId).join(',')}`).sort(),
    tuplets: p.tuplets.map((t) => `${t.laneId}@${t.onset.join('/')}+${t.duration.join('/')} ${t.actual}:${t.normal}`).sort(),
    harmonies: p.harmonies.map((h) => `${h.time.join('/')}=${h.label}`),
    directions: p.directions.map((d) => `${d.time.join('/')} ${d.target} ${d.value}`).sort(),
  };
}

describe('テキスト記法 v1', () => {
  const { project: p, warnings } = parseNotation(ASA);

  it('仕様の「朝の光」を読み込める（拍数・歌詞・連符・調・拍子）', () => {
    const ms = computeMeasures(p);
    expect(ms.map((m) => m.length)).toEqual([rat(4), rat(4), rat(3)]);
    expect(ms[2]!.key).toEqual({ fifths: 1, mode: 'major' });
    expect(ms[2]!.rehearsal).toBe('A');
    expect(ms[2]!.tempo).toBe(72);
    expect(p.tuplets).toHaveLength(1);
    expect(p.ties).toHaveLength(1);
    expect(p.slurs).toHaveLength(1);
    // S 第1小節の歌詞は4発音（タイの継続を除く）
    const s1 = p.lyrics.filter((l) => l.verse === 1 && p.events[l.noteId]!.laneId === 'S' && computeMeasures(p)[0]!.length[0] > p.events[l.noteId]!.onset[0] / p.events[l.noteId]!.onset[1]);
    expect(s1).toHaveLength(4);
    expect(p.lyrics.filter((l) => eq(p.events[l.noteId]!.onset, rat(0)) && l.verse === 1)).toHaveLength(4);
    expect(p.lyrics.filter((l) => l.verse === 1 && p.events[l.noteId]!.laneId === 'S')).toHaveLength(4 + 4 + 3);
    const ka = p.lyrics.find((l) => l.text === 'か')!;
    expect(ka.extendTo).toHaveLength(2);
    expect(p.lyrics.find((l) => l.text === 'Glo')!.syllabic).toBe('begin');
    expect(p.lyrics.find((l) => l.text === 'ry')!.syllabic).toBe('end');
    expect(p.directions.map((d) => `${d.kind}:${d.value}`)).toEqual(['dynamic:p', 'wedge:crescendo', 'pedal:', 'dynamic:mf']);
    expect(p.measures[2]!.repeatEnd).toBe(2);
    expect(p.harmonies.map((h) => h.label)).toEqual(['Ⅰ', 'Ⅳ', 'Ⅰ']);
    const acc = Object.values(p.events).find((e) => e.kind === 'note' && e.marks?.includes('accent'));
    expect(acc).toBeTruthy();
  });

  it('@span（松葉・ペダル）と @bar（反復）を読み込み、未対応の種類は黙って捨てず警告する', () => {
    expect(warnings).toHaveLength(0);
    const r = parseNotation('meter: 4/4\nkey: Do major\nparts: S\n\nM 1\nS: Do@5:1\n@span 0 4 all accel\n');
    expect(r.warnings.join('\n')).toContain('@span accel');
  });

  it('MusicXML に出力できる（連符・強弱・和声ラベル・記号）', () => {
    const { xml } = exportMusicXml(p, { date: '2026-12-08' });
    save('asanohikari.musicxml', xml);
    expect(xml).toContain('<actual-notes>3</actual-notes>');
    expect(xml).toContain('<dynamics><p/></dynamics>');
    expect(xml).toContain('<words>Ⅳ</words>');
    expect(xml).toContain('<accent/>');
    expect(xml).toContain('<fermata type="upright"/>');
  });

  it('正規形で書き出し → 読み込みで同じ内容（往復）', () => {
    const { text, warnings: w } = serializeNotation(p);
    expect(w).toEqual([]);
    const back = parseNotation(text).project;
    expect(signature(back)).toEqual(signature(p));
  });

  it('コマンドで作った曲も往復する（小節またぎの音は ~~ で1音に戻る）', () => {
    const m = morningFixture();
    const { text } = serializeNotation(m);
    expect(text).toContain('Do@3:1~~');
    const back = parseNotation(text).project;
    expect(signature(back)).toEqual(signature(m));
  });

  it('相対オクターブ・音価の省略・日本語音名・全角', () => {
    const src = 'parts: S\nM 1\nS: ド@5:8 レ ミ ファ ソ:2\nM 2\nS: Do, Si\' ｒ：２\n';
    const q = parseNotation(src).project;
    expect(names(q, 'S')).toEqual([
      'ド5@0/1+1/2',
      'レ5@1/2+1/2',
      'ミ5@1/1+1/2',
      'ファ5@3/2+1/2',
      'ソ5@2/1+2/1',
      // ソ5 に最も近いドはド6、「,」で1つ下 → ド5。ド5 に最も近いシはシ4、「'」で1つ上 → シ5
      'ド5@4/1+1/1',
      'シ5@5/1+1/1',
      'r@6/1+2/1',
    ]);
  });

  it('エラーは行・列つきで、データを作らない', () => {
    try {
      parseNotation('parts: S\nM 1\nS: Do@5:4 Xa:4 Mi:2\n');
      throw new Error('should fail');
    } catch (e) {
      expect(e).toBeInstanceOf(NotationParseError);
      const err = (e as NotationParseError).errors[0]!;
      expect(err.line).toBe(3);
      expect(err.col).toBe(11); // 「Xa」の位置
    }
    expect(() => parseNotation('parts: S\nM 1\nS: Do@5:4 Re:4\n')).toThrow(/長さが合いません/);
    expect(() => parseNotation('parts: S\nM 1\nS: Do@5:4~ Re:4 Mi:2\n')).toThrow(/同じ綴り/);
    expect(() => parseNotation('parts: S\nM 1\nS: Do@5:1\nL.S.1: あ い\n')).toThrow(/一致しません/);
  });
});

describe('JSON 移行', () => {
  it('schema 1 のファイルを読み込める', () => {
    const p = createProject();
    const { tuplets: _a, harmonies: _b, directions: _c, ...old } = p;
    void _a;
    void _b;
    void _c;
    const text = JSON.stringify({ format: 'choral-composer', schemaVersion: 1, savedAt: '', project: { ...old, schemaVersion: 1 } });
    const q = deserializeProject(text);
    expect(q.schemaVersion).toBe(3);
    expect(q.tuplets).toEqual([]);
  });
});
