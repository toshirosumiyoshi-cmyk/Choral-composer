/**
 * 再生スケジュール（純粋関数）。正規モデルから「いつ・どの音を・どれだけ」鳴らすかを作る。
 * - タイでつながった音は1回の発音（再発音しない）。重音は同時に鳴らす。
 * - テンポは曲頭の tempo と、小節ごとの tempo 指定（小節頭で切替）。文字標語から速度曲線は推定しない。
 */
import { computeMeasures, totalLength } from '../domain/measures';
import { eventEnd } from '../domain/project';
import { toNumber, type Rational } from '../domain/rational';
import { midi } from '../domain/pitch';
import type { Id, NoteEvent, Project } from '../domain/types';

export interface TempoSegment {
  /** 開始位置（四分音符）。 */
  readonly q: number;
  readonly bpm: number;
  /** この区間の開始時刻（秒、速度倍率 1 のとき）。 */
  readonly sec: number;
}

export function tempoMap(p: Project): TempoSegment[] {
  const ms = computeMeasures(p);
  const segs: TempoSegment[] = [];
  let bpm = p.tempo;
  let sec = 0;
  let lastQ = 0;
  segs.push({ q: 0, bpm, sec: 0 });
  for (const m of ms) {
    if (m.tempo !== undefined && m.tempo !== bpm) {
      const q = toNumber(m.start);
      sec += ((q - lastQ) * 60) / bpm;
      bpm = m.tempo;
      lastQ = q;
      if (q === 0) segs[0] = { q: 0, bpm, sec: 0 };
      else segs.push({ q, bpm, sec });
    }
  }
  return segs;
}

/** 四分音符位置 → 秒。 */
export function qToSec(map: readonly TempoSegment[], q: number): number {
  let seg = map[0]!;
  for (const s of map) if (s.q <= q) seg = s;
  return seg.sec + ((q - seg.q) * 60) / seg.bpm;
}

/** 秒 → 四分音符位置。 */
export function secToQ(map: readonly TempoSegment[], sec: number): number {
  let seg = map[0]!;
  for (const s of map) if (s.sec <= sec) seg = s;
  return seg.q + ((sec - seg.sec) * seg.bpm) / 60;
}

export interface PlayNote {
  readonly laneId: Id;
  readonly midi: number;
  /** 開始・終了（四分音符位置）。 */
  readonly startQ: number;
  readonly endQ: number;
  readonly gain: number;
}

export interface MixOptions {
  readonly muted?: ReadonlySet<Id>;
  readonly solo?: ReadonlySet<Id>;
  /** レーンごとの音量（0..1、既定 1）。 */
  readonly volume?: ReadonlyMap<Id, number>;
}

export function isAudible(laneId: Id, mix: MixOptions): boolean {
  if (mix.solo && mix.solo.size > 0) return mix.solo.has(laneId);
  return !(mix.muted?.has(laneId) ?? false);
}

/** [fromQ, toQ) で鳴る音。区間の途中から始まる音は fromQ から鳴らす。 */
export function buildPlayNotes(p: Project, fromQ: number, toQ: number | undefined, mix: MixOptions = {}): PlayNote[] {
  const end = toQ ?? toNumber(totalLength(computeMeasures(p)));
  const tieNext = new Map(p.ties.map((t) => [t.from, t.to]));
  const tieTargets = new Set(p.ties.map((t) => t.to));
  const dyns = p.directions
    .filter((d) => d.kind === 'dynamic')
    .map((d) => ({ q: toNumber(d.time), target: d.target, value: d.value }))
    .sort((a, b) => a.q - b.q);
  const out: PlayNote[] = [];
  for (const e of Object.values(p.events)) {
    if (e.kind !== 'note' || tieTargets.has(e.id)) continue;
    if (!isAudible(e.laneId, mix)) continue;
    // タイの連鎖の終端まで伸ばす
    let last: NoteEvent = e;
    const seen = new Set<Id>([e.id]);
    for (let nx = tieNext.get(last.id); nx && !seen.has(nx); nx = tieNext.get(last.id)) {
      const n = p.events[nx];
      if (!n || n.kind !== 'note') break;
      seen.add(nx);
      last = n;
    }
    const s = toNumber(e.onset);
    const t = toNumber(eventEnd(last));
    if (t <= fromQ || s >= end) continue;
    out.push({
      laneId: e.laneId,
      midi: midi(e.pitch),
      startQ: Math.max(s, fromQ),
      endQ: Math.min(t, end),
      gain: (mix.volume?.get(e.laneId) ?? 1) * dynamicGain(dyns, e.laneId, s) * (e.marks?.includes('accent') || e.marks?.includes('marcato') ? 1.25 : 1),
    });
  }
  return out.sort((a, b) => a.startQ - b.startQ || a.midi - b.midi);
}

/** 強弱 → 音量の目安（文字標語・松葉から音量曲線は推定しない）。 */
const DYNAMIC_GAIN: Record<string, number> = { ppp: 0.35, pp: 0.45, p: 0.6, mp: 0.75, mf: 0.9, f: 1.05, ff: 1.2, fff: 1.35, fp: 1.0 };
const ACCENT_DYNAMICS = new Set(['sf', 'sfz', 'sffz', 'sfp', 'rfz', 'fz']);

function dynamicGain(dyns: readonly { q: number; target: string; value: string }[], laneId: Id, q: number): number {
  let level = 1; // 強弱の指定がなければ等倍
  for (const d of dyns) {
    if (d.q > q + 1e-9) break;
    if (d.target !== 'all' && d.target !== laneId) continue;
    if (ACCENT_DYNAMICS.has(d.value)) {
      if (Math.abs(d.q - q) < 1e-9) return Math.max(level, 0.9) * 1.35;
      continue;
    }
    level = DYNAMIC_GAIN[d.value] ?? level;
  }
  return level;
}

// ---------------------------------------------------------------- 反復・D.C./D.S. の演奏順

export interface PlaySegment {
  /** 楽譜上の区間（四分音符位置）。 */
  readonly from: number;
  readonly to: number;
}

/**
 * 演奏順（楽譜上の区間の列）。反復記号・番括弧と、文字の指示（D.C. / D.S. / Fine / To Coda）、
 * セーニョ・コーダ記号に従う。D.C./D.S. の後は反復をしない（一般的な慣習）。
 */
export function playOrder(p: Project): PlaySegment[] {
  const ms = computeMeasures(p);
  const n = ms.length;
  const defs = p.measures;
  const words = (i: number, test: (t: string) => boolean) =>
    p.directions.some((d) => {
      if (d.kind !== 'words') return false;
      const m = ms[i]!;
      const q = toNumber(d.time);
      return q >= toNumber(m.start) && q < toNumber(m.start) + toNumber(m.length) && test(d.value.replace(/\s+/g, ' ').trim().toLowerCase());
    });
  const marked = (kind: 'segno' | 'coda') =>
    ms.findIndex((m) => p.directions.some((d) => d.kind === kind && toNumber(d.time) >= toNumber(m.start) && toNumber(d.time) < toNumber(m.start) + toNumber(m.length)));
  const isDC = (t: string) => t.startsWith('d.c.') || t.startsWith('da capo');
  const isDS = (t: string) => t.startsWith('d.s.') || t.startsWith('dal segno');
  const segno = marked('segno');
  const codaMeasures = ms.map((_, i) => i).filter((i) => p.directions.some((d) => d.kind === 'coda' && toNumber(d.time) >= toNumber(ms[i]!.start) && toNumber(d.time) < toNumber(ms[i]!.start) + toNumber(ms[i]!.length)));
  // 番括弧のまとまり：開始小節 → 終了小節
  const endingEnd = (i: number) => {
    let j = i;
    while (j + 1 < n && defs[j + 1]?.ending === defs[i]?.ending) j++;
    return j;
  };
  const order: number[] = [];
  let i = 0;
  let repeatStart = 0;
  let pass = 1;
  const done = new Set<number>(); // 反復済みの終了小節
  let jumped = false;
  let guard = 0;
  while (i < n && guard++ < n * 12) {
    const def = defs[i] ?? {};
    // 反復開始：初めて通るときだけ区間の始まりにする（戻ってきたときは回数を保つ）
    if (def.repeatStart && !order.includes(i)) {
      repeatStart = i;
      pass = 1;
    }
    if (def.ending && (i === 0 || defs[i - 1]?.ending !== def.ending)) {
      const nums = def.ending.split(',').map(Number);
      const e = endingEnd(i);
      const skip = jumped ? defs[e]?.repeatEnd !== undefined : !nums.includes(pass);
      if (skip) {
        i = e + 1;
        continue;
      }
    }
    order.push(i);
    if (jumped && words(i, (t) => t === 'fine')) break;
    if (jumped && words(i, (t) => t.startsWith('to coda'))) {
      const dest = codaMeasures.find((c) => c > i);
      if (dest !== undefined) {
        i = dest;
        continue;
      }
    }
    if (!jumped && words(i, isDC)) {
      jumped = true;
      i = 0;
      continue;
    }
    if (!jumped && words(i, isDS) && segno >= 0) {
      jumped = true;
      i = segno;
      continue;
    }
    if (def.repeatEnd && !jumped && !done.has(i)) {
      if (pass < def.repeatEnd) {
        pass++;
        i = repeatStart;
        continue;
      }
      done.add(i);
      pass = 1;
      repeatStart = i + 1;
    }
    i++;
  }
  // 連続する小節をまとめる
  const segs: PlaySegment[] = [];
  for (const k of order) {
    const m = ms[k]!;
    const from = toNumber(m.start);
    const to = from + toNumber(m.length);
    const last = segs[segs.length - 1];
    if (last && Math.abs(last.to - from) < 1e-9) segs[segs.length - 1] = { from: last.from, to };
    else segs.push({ from, to });
  }
  return segs;
}

/** 演奏順に構造（反復・D.C. など）があるか。 */
export function hasStructure(p: Project): boolean {
  return (
    p.measures.some((m) => m.repeatEnd || m.ending) ||
    p.directions.some((d) => d.kind === 'words' && /^(d\.c\.|d\.s\.|da capo|dal segno)/i.test(d.value.trim()))
  );
}

export function rationalQ(r: Rational): number {
  return toNumber(r);
}
