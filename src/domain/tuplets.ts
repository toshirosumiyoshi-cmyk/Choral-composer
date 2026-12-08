/**
 * 連符の計算と整合性検査。
 * 連符 a:b は「記譜音価の合計 × b/a ＝ 実時間」。区間内のイベントは記譜音価 = 実時間 × a/b。
 */
import { computeMeasures, measureAt } from './measures';
import { eventEnd, laneEvents, overlaps } from './project';
import { add, div, eq, gt, isPositive, isRational, le, lt, mul, rat, sub, type Rational } from './rational';
import { decomposeDuration, rationalToWritten } from './durations';
import type { Id, MusicEvent, Project, TupletGroup, WrittenDuration } from './types';

export const MAX_TUPLET = 32;

export function tupletEnd(t: TupletGroup): Rational {
  return add(t.onset, t.duration);
}

/** 実時間 → 記譜上の長さ（a/b 倍）。 */
export function toWrittenLength(t: Pick<TupletGroup, 'actual' | 'normal'>, d: Rational): Rational {
  return mul(d, rat(t.actual, t.normal));
}

/** 記譜上の長さ → 実時間（b/a 倍）。 */
export function toActualLength(t: Pick<TupletGroup, 'actual' | 'normal'>, d: Rational): Rational {
  return mul(d, rat(t.normal, t.actual));
}

/** 連符内の1つ分（区間 ÷ a）。 */
export function tupletUnit(t: Pick<TupletGroup, 'duration' | 'actual'>): Rational {
  return div(t.duration, rat(t.actual));
}

/** 1つ分の記譜音価（区間 ÷ b）。単一音符で書けなければ null。 */
export function tupletUnitWritten(t: Pick<TupletGroup, 'duration' | 'normal'>): WrittenDuration | null {
  return rationalToWritten(div(t.duration, rat(t.normal)));
}

export function tupletOf(p: Project, e: MusicEvent): TupletGroup | undefined {
  const id = e.tupletIds?.[0];
  return id ? p.tuplets.find((t) => t.id === id) : undefined;
}

/** レーンの時刻 t を含む連符。 */
export function tupletAt(p: Project, laneId: Id, t: Rational): TupletGroup | undefined {
  return p.tuplets.find((x) => x.laneId === laneId && le(x.onset, t) && lt(t, tupletEnd(x)));
}

/** 区間 [start,end) と重なる連符。 */
export function tupletsOverlapping(p: Project, laneId: Id, start: Rational, end: Rational): TupletGroup[] {
  return p.tuplets.filter((x) => x.laneId === laneId && overlaps(start, end, x.onset, tupletEnd(x)));
}

export function tupletMembers(p: Project, t: TupletGroup): MusicEvent[] {
  return laneEvents(p, t.laneId).filter((e) => e.tupletIds?.[0] === t.id);
}

export function formatTuplet(t: Pick<TupletGroup, 'actual' | 'normal'>): string {
  return t.actual === 3 && t.normal === 2 ? '3連' : `${t.actual}:${t.normal}`;
}

export interface TupletProblem {
  readonly code: string;
  readonly message: string;
  readonly id?: Id;
}

/** 連符の構造検査（validateProject と各コマンドの事後検査で使う）。 */
export function tupletProblems(p: Project): TupletProblem[] {
  const out: TupletProblem[] = [];
  const laneIds = new Set(p.lanes.map((l) => l.id));
  const ids = new Set<Id>();
  let measures;
  try {
    measures = computeMeasures(p);
  } catch {
    return out;
  }
  for (const t of p.tuplets) {
    if (ids.has(t.id)) out.push({ code: 'tuplet.duplicate', message: `連符IDが重複しています: ${t.id}`, id: t.id });
    ids.add(t.id);
    if (!laneIds.has(t.laneId)) out.push({ code: 'tuplet.lane', message: '連符のレーンがありません', id: t.id });
    if (!Number.isInteger(t.actual) || !Number.isInteger(t.normal) || t.actual < 2 || t.normal < 1 || t.actual > MAX_TUPLET || t.normal > MAX_TUPLET || t.actual === t.normal) {
      out.push({ code: 'tuplet.ratio', message: `連符の比率が不正です（${t.actual}:${t.normal}）`, id: t.id });
      continue;
    }
    if (!isRational(t.onset) || !isRational(t.duration) || !isPositive(t.duration)) {
      out.push({ code: 'tuplet.time', message: '連符の時刻・長さが不正です', id: t.id });
      continue;
    }
    const m = measureAt(measures, t.onset);
    if (!m || gt(tupletEnd(t), add(m.start, m.length)))
      out.push({ code: 'tuplet.barline', message: '連符は1小節の中に収めてください', id: t.id });
    const others = p.tuplets.filter((o) => o !== t && o.laneId === t.laneId && overlaps(t.onset, tupletEnd(t), o.onset, tupletEnd(o)));
    if (others.length > 0) out.push({ code: 'tuplet.overlap', message: '同じレーンで連符が重なっています（入れ子は未対応）', id: t.id });
  }
  const byId = new Map(p.tuplets.map((t) => [t.id, t]));
  for (const e of Object.values(p.events)) {
    const tids = e.tupletIds ?? [];
    if (tids.length > 1) out.push({ code: 'tuplet.nested', message: '入れ子の連符は未対応です', id: e.id });
    const t = tids[0] ? byId.get(tids[0]) : undefined;
    if (tids[0] && !t) {
      out.push({ code: 'tuplet.missing', message: `イベントの連符がありません: ${e.id}`, id: e.id });
      continue;
    }
    if (t) {
      if (t.laneId !== e.laneId || lt(e.onset, t.onset) || gt(eventEnd(e), tupletEnd(t)))
        out.push({ code: 'tuplet.outside', message: '連符の音が連符の区間からはみ出しています', id: e.id });
      else if (!decomposeDuration(toWrittenLength(t, e.duration)))
        out.push({ code: 'tuplet.notatable', message: '連符の中で記譜できない長さの音があります', id: e.id });
    } else {
      // 連符に属さないイベントが連符の区間に入っていないか
      const hit = tupletsOverlapping(p, e.laneId, e.onset, eventEnd(e));
      if (hit.length > 0) out.push({ code: 'tuplet.intrude', message: '連符の区間に連符でない音が重なっています', id: e.id });
    }
  }
  return out;
}

/** 連符区間内の [from,to) を記譜音価の列にする（空欄の休符・分割用）。 */
export function notateInTuplet(t: TupletGroup, from: Rational, to: Rational): WrittenDuration[] | null {
  if (!isPositive(sub(to, from))) return [];
  return decomposeDuration(toWrittenLength(t, sub(to, from)));
}

export function sameTupletShape(a: TupletGroup, b: TupletGroup): boolean {
  return a.actual === b.actual && a.normal === b.normal && eq(a.duration, b.duration);
}
