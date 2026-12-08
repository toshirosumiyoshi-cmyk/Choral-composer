import { add, gt, le, lt, mul, rat, sub, ZERO, type Rational } from './rational';
import type { KeySignature, Meter, Project } from './types';

/** 拍子から計算される小節の長さ（四分音符=1）。4/4→4、3/4→3、6/8→3。 */
export function meterLength(m: Meter): Rational {
  return mul(rat(m.beats), rat(4, m.beatType));
}

export interface MeasureInfo {
  /** 1始まりの正規小節番号。 */
  readonly number: number;
  readonly start: Rational;
  readonly length: Rational;
  readonly meter: Meter;
  readonly key: KeySignature;
  /** この小節で拍子・調が変わったか。 */
  readonly meterChanged: boolean;
  readonly keyChanged: boolean;
  readonly isPickup: boolean;
  readonly rehearsal?: string;
  readonly tempo?: number;
}

/** 小節の開始位置などを導出する（絶対時刻と小節オフセットを二重に持たない）。 */
export function computeMeasures(project: Pick<Project, 'measures'>): MeasureInfo[] {
  const out: MeasureInfo[] = [];
  let start: Rational = ZERO;
  let meter: Meter | undefined;
  let key: KeySignature | undefined;
  project.measures.forEach((def, i) => {
    const meterChanged = def.meter !== undefined;
    const keyChanged = def.key !== undefined;
    meter = def.meter ?? meter;
    key = def.key ?? key;
    if (!meter || !key) throw new Error('第1小節に拍子と調が必要です');
    const length = def.length ?? meterLength(meter);
    const info: MeasureInfo = {
      number: i + 1,
      start,
      length,
      meter,
      key,
      meterChanged,
      keyChanged,
      isPickup: i === 0 && def.length !== undefined && lt(def.length, meterLength(meter)),
      ...(def.rehearsal !== undefined ? { rehearsal: def.rehearsal } : {}),
      ...(def.tempo !== undefined ? { tempo: def.tempo } : {}),
    };
    out.push(info);
    start = add(start, length);
  });
  return out;
}

export function totalLength(measures: readonly MeasureInfo[]): Rational {
  const last = measures[measures.length - 1];
  return last ? add(last.start, last.length) : ZERO;
}

/** 時刻 t を含む小節（末尾ちょうどは最後の小節の外）。 */
export function measureAt(measures: readonly MeasureInfo[], t: Rational): MeasureInfo | undefined {
  for (const m of measures) {
    if (le(m.start, t) && lt(t, add(m.start, m.length))) return m;
  }
  return undefined;
}

/** [start, end) と交差する小節線（小節開始位置、start より後・end より前）。 */
export function barlinesWithin(measures: readonly MeasureInfo[], start: Rational, end: Rational): Rational[] {
  return measures.map((m) => m.start).filter((s) => gt(s, start) && lt(s, end));
}

/** 拍の長さ（四分音符=1）。複合拍子（6/8, 9/8, 12/8）は付点の拍。 */
export function beatLength(m: Meter): Rational {
  if (m.beatType === 8 && m.beats % 3 === 0 && m.beats > 3) return rat(3, 2);
  return rat(4, m.beatType);
}

export function offsetInMeasure(measures: readonly MeasureInfo[], t: Rational): Rational | undefined {
  const m = measureAt(measures, t);
  return m ? sub(t, m.start) : undefined;
}
