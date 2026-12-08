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
      gain: mix.volume?.get(e.laneId) ?? 1,
    });
  }
  return out.sort((a, b) => a.startQ - b.startQ || a.midi - b.midi);
}

export function rationalQ(r: Rational): number {
  return toNumber(r);
}
