/**
 * ピアノの入力（仕様 §8.2）：重音の配置、前の音・和音の複製、伴奏パターン。
 * 合唱の和音入力（4声へ同時配置）とは別物：ここは同じレーンに同時音（chordGroupId）を置く。
 * いずれも既存の音を無断で消さない（重なれば確認）。1回の操作 = 1トランザクション。
 */
import { chordTones } from '../domain/harmony';
import { computeMeasures, measureAt } from '../domain/measures';
import { eventEnd, eventsOverlapping, laneEvents, newId } from '../domain/project';
import { midi, pitchEquals, type Alter, type Pitch, type Step } from '../domain/pitch';
import { add, eq, gt, isPositive, lt, min, sub, type Rational } from '../domain/rational';
import { tupletsOverlapping } from '../domain/tuplets';
import type { Id, MusicEvent, NoteEvent, Project } from '../domain/types';
import { ensureLength } from './edit';
import { fail, type CommandResult } from './result';

interface NewEvent {
  laneId: Id;
  onset: Rational;
  duration: Rational;
  pitches: readonly Pitch[] | null; // null = 休符
}

/** lanes の [start, end) を新しいイベントで置き換える（重なりは確認）。 */
function writeRegion(
  p: Project,
  laneIds: readonly Id[],
  start: Rational,
  end: Rational,
  items: readonly NewEvent[],
  force: boolean,
): CommandResult<{ ids: Id[] }> {
  for (const l of laneIds) {
    if (!p.lanes.some((x) => x.id === l)) return fail('lane', `レーンがありません: ${l}`);
    if (tupletsOverlapping(p, l, start, end).length > 0) return fail('tuplet', '連符の区間には配置できません（先に連符を解除してください）');
  }
  const hits = laneIds.flatMap((l) => eventsOverlapping(p, l, start, end));
  if (hits.length > 0 && !force) return fail('collision', `配置先に既存の音・休符が${hits.length}個あります。置き換えますか？`, true);
  const drop = new Set(hits.map((e) => e.id));
  const events: Record<Id, MusicEvent> = {};
  for (const [k, e] of Object.entries(p.events)) if (!drop.has(k)) events[k] = e;
  const ids: Id[] = [];
  for (const it of items) {
    if (!it.pitches || it.pitches.length === 0) {
      const id = newId('r');
      events[id] = { id, laneId: it.laneId, onset: it.onset, duration: it.duration, kind: 'rest' };
      ids.push(id);
      continue;
    }
    const group = it.pitches.length > 1 ? newId('c') : undefined;
    for (const pitch of it.pitches) {
      const id = newId('n');
      events[id] = { id, laneId: it.laneId, onset: it.onset, duration: it.duration, kind: 'note', pitch, ...(group ? { chordGroupId: group } : {}) };
      ids.push(id);
    }
  }
  let proj: Project = {
    ...p,
    events,
    ties: p.ties.filter((t) => !drop.has(t.from) && !drop.has(t.to)),
    slurs: p.slurs.filter((s) => !drop.has(s.start) && !drop.has(s.end)),
    lyrics: p.lyrics
      .filter((l) => !drop.has(l.noteId))
      .map((l) => (l.extendTo?.some((x) => drop.has(x)) ? { ...l, extendTo: l.extendTo.filter((x) => !drop.has(x)) } : l)),
  };
  proj = ensureLength(proj, end);
  return { ok: true, project: proj, ids, ...(hits.length > 0 ? { notes: [`${hits.length}個を置き換えました`] } : {}) };
}

/** 重音（または単音）を置く。同じ音高の重複は1つにまとめる。 */
export function placeNotes(
  p: Project,
  spec: { laneId: Id; time: Rational; duration: Rational; pitches: readonly Pitch[] },
  opts: { force?: boolean } = {},
): CommandResult<{ ids: Id[] }> {
  if (!isPositive(spec.duration)) return fail('duration', '長さが0です');
  const uniq: Pitch[] = [];
  for (const x of spec.pitches) if (!uniq.some((u) => pitchEquals(u, x))) uniq.push(x);
  if (uniq.length === 0) return fail('chord.empty', '音を選んでください');
  if (uniq.length > 10) return fail('chord.many', '重音は10音までです');
  uniq.sort((a, b) => midi(a) - midi(b));
  const end = add(spec.time, spec.duration);
  return writeRegion(p, [spec.laneId], spec.time, end, [{ laneId: spec.laneId, onset: spec.time, duration: spec.duration, pitches: uniq }], !!opts.force);
}

/** 直前の確定イベント（重音はまとめて）。 */
export function previousGroup(p: Project, laneId: Id, time: Rational): MusicEvent[] {
  const before = laneEvents(p, laneId).filter((e) => !gt(eventEnd(e), time));
  const last = before[before.length - 1];
  if (!last) return [];
  if (last.kind === 'note' && last.chordGroupId)
    return before.filter((e) => e.kind === 'note' && e.chordGroupId === last.chordGroupId);
  return [last];
}

/** 前の音・和音を複製して置く（duration 省略時は元の長さ）。 */
export function repeatPrevious(
  p: Project,
  laneId: Id,
  time: Rational,
  duration: Rational | undefined,
  opts: { force?: boolean } = {},
): CommandResult<{ ids: Id[]; duration: Rational }> {
  const g = previousGroup(p, laneId, time);
  if (g.length === 0) return fail('repeat.none', '前の音がありません');
  const d = duration ?? g[0]!.duration;
  const pitches = g[0]!.kind === 'note' ? (g as NoteEvent[]).map((n) => n.pitch) : null;
  const r = writeRegion(p, [laneId], time, add(time, d), [{ laneId, onset: time, duration: d, pitches }], !!opts.force);
  return r.ok ? { ...r, duration: d } : r;
}

// ---------------------------------------------------------------- 伴奏パターン

export type PatternKind = 'block' | 'arpeggio' | 'alberti' | 'waltz';
export const PATTERN_LABELS: Record<PatternKind, string> = {
  block: '刻み（和音の反復）＋バス',
  arpeggio: '分散和音（右手）＋バス',
  alberti: 'アルベルティ・バス（左手）',
  waltz: 'バス＋後打ちの和音',
};

export interface PatternSpec {
  readonly start: Rational;
  readonly end: Rational;
  readonly pattern: PatternKind;
  /** 刻みの単位（四分音符 = 1）。 */
  readonly unit: Rational;
  readonly rhLaneId?: Id;
  readonly lhLaneId?: Id;
}

interface ChordSegment {
  start: Rational;
  end: Rational;
  tones: { step: Step; alter: Alter }[];
  bass: { step: Step; alter: Alter };
  source: 'label' | 'voices';
}

/** 音名を minMidi 以上の最も低い音高にする。 */
function atOrAbove(t: { step: Step; alter: Alter }, minMidi: number): Pitch {
  for (let o = 0; o <= 9; o++) {
    const p = { step: t.step, alter: t.alter, octave: o };
    if (midi(p) >= minMidi) return p;
  }
  return { step: t.step, alter: t.alter, octave: 9 };
}

/** 密集配置（minMidi 以上から積む）。 */
function closed(tones: readonly { step: Step; alter: Alter }[], minMidi: number): Pitch[] {
  return tones.map((t) => atOrAbove(t, minMidi)).sort((a, b) => midi(a) - midi(b));
}

/** 範囲の和音列：和声ラベル（構造化された和音）を優先し、なければ四声の鳴っている音から作る。 */
export function chordSegments(p: Project, start: Rational, end: Rational): { segments: ChordSegment[]; unknown: number } {
  const ms = computeMeasures(p);
  const hs = [...p.harmonies].sort((a, b) => (lt(a.time, b.time) ? -1 : 1));
  // 区切り：開始時点 + 範囲内のラベル位置
  const cuts: Rational[] = [start, ...hs.map((h) => h.time).filter((t) => gt(t, start) && lt(t, end))];
  const satb = ['S', 'A', 'T', 'B'].filter((id) => p.lanes.some((l) => l.id === id));
  const segments: ChordSegment[] = [];
  let unknown = 0;
  cuts.forEach((c, i) => {
    const segEnd = cuts[i + 1] ?? end;
    const h = [...hs].reverse().find((x) => !gt(x.time, c));
    const key = (measureAt(ms, c) ?? ms[ms.length - 1]!).key;
    if (h?.chord) {
      const ts = chordTones(key, h.chord);
      if (ts) {
        const bassMember = Math.min(h.chord.inversion, ts.length - 1);
        segments.push({ start: c, end: segEnd, tones: ts.map((t) => ({ step: t.step, alter: t.alter })), bass: ts.find((t) => t.member === bassMember) ?? ts[0]!, source: 'label' });
        return;
      }
    }
    // 四声で鳴っている音
    const sounding: Pitch[] = [];
    for (const l of satb)
      for (const e of eventsOverlapping(p, l, c, add(c, [1, 64]))) if (e.kind === 'note') sounding.push(e.pitch);
    if (sounding.length === 0) {
      unknown++;
      return;
    }
    sounding.sort((a, b) => midi(a) - midi(b));
    const tones: { step: Step; alter: Alter }[] = [];
    for (const s of sounding) if (!tones.some((t) => t.step === s.step && t.alter === s.alter)) tones.push({ step: s.step, alter: s.alter });
    segments.push({ start: c, end: segEnd, tones, bass: { step: sounding[0]!.step, alter: sounding[0]!.alter }, source: 'voices' });
  });
  return { segments, unknown };
}

/** 伴奏パターンを配置する（右手・左手の範囲を置き換え）。 */
export function applyPattern(
  p: Project,
  spec: PatternSpec,
  opts: { force?: boolean } = {},
): CommandResult<{ ids: Id[]; chords: number; fromLabels: number; fromVoices: number; unknown: number }> {
  const rh = spec.rhLaneId ?? 'PR';
  const lh = spec.lhLaneId ?? 'PL';
  if (!p.lanes.some((l) => l.id === rh) || !p.lanes.some((l) => l.id === lh)) return fail('lane', 'ピアノの声部がありません');
  if (!gt(spec.end, spec.start)) return fail('range', '範囲が空です');
  if (!isPositive(spec.unit)) return fail('unit', '刻みの単位が不正です');
  const { segments, unknown } = chordSegments(p, spec.start, spec.end);
  if (segments.length === 0) return fail('pattern.chords', '和音が分かりません。和音入力で和声ラベルを付けるか、四声を先に入力してください');
  const items: NewEvent[] = [];
  const steps = (s: ChordSegment) => {
    const out: { at: Rational; d: Rational; i: number }[] = [];
    let at = s.start;
    let i = 0;
    while (lt(at, s.end)) {
      const d = min(spec.unit, sub(s.end, at));
      out.push({ at, d, i });
      at = add(at, d);
      i++;
    }
    return out;
  };
  const ms = computeMeasures(p);
  for (const s of segments) {
    const segLen = sub(s.end, s.start);
    const bass = atOrAbove(s.bass, 40); // E2 以上
    const rhChord = closed(s.tones, 60); // C4 以上の密集
    switch (spec.pattern) {
      case 'block':
        for (const st of steps(s)) items.push({ laneId: rh, onset: st.at, duration: st.d, pitches: rhChord });
        items.push({ laneId: lh, onset: s.start, duration: segLen, pitches: [bass] });
        break;
      case 'arpeggio': {
        const arp = [...rhChord, { ...rhChord[0]!, octave: rhChord[0]!.octave + 1 }];
        for (const st of steps(s)) items.push({ laneId: rh, onset: st.at, duration: st.d, pitches: [arp[st.i % arp.length]!] });
        items.push({ laneId: lh, onset: s.start, duration: segLen, pitches: [bass] });
        break;
      }
      case 'alberti': {
        const low = atOrAbove(s.bass, 48);
        const rest = closed(
          s.tones.filter((t) => !(t.step === s.bass.step && t.alter === s.bass.alter)),
          midi(low) + 1,
        );
        const mid = rest[0] ?? low;
        const high = rest[1] ?? rest[0] ?? low;
        const fig = [low, high, mid, high];
        for (const st of steps(s)) items.push({ laneId: lh, onset: st.at, duration: st.d, pitches: [fig[st.i % 4]!] });
        break;
      }
      case 'waltz':
        for (const st of steps(s)) {
          const m = measureAt(ms, st.at);
          const down = !!m && eq(st.at, m.start);
          items.push({ laneId: lh, onset: st.at, duration: st.d, pitches: down ? [bass] : null });
          items.push({ laneId: rh, onset: st.at, duration: st.d, pitches: down ? null : rhChord });
        }
        break;
    }
  }
  const lanes = spec.pattern === 'alberti' ? [lh] : [rh, lh];
  const r = writeRegion(p, lanes, spec.start, spec.end, items, !!opts.force);
  if (!r.ok) return r;
  const fromLabels = segments.filter((s) => s.source === 'label').length;
  const fromVoices = segments.length - fromLabels;
  const note = `${segments.length}個の和音で伴奏を置きました（和声ラベルから ${fromLabels}・四声から ${fromVoices}${unknown ? `・和音不明で空けた区間 ${unknown}` : ''}）`;
  return { ...r, chords: segments.length, fromLabels, fromVoices, unknown, notes: [...(r.notes ?? []), note] };
}
