import { eq, ge, isPositive, mul, rat, sub, type Rational } from './rational';
import type { WrittenDuration } from './types';

export const DENOMINATORS = [1, 2, 4, 8, 16, 32] as const;

/** 記譜音価の実時間長（四分音符=1）。付点1つ×1.5、2つ×1.75。 */
export function writtenToRational(w: WrittenDuration): Rational {
  const base = rat(4, w.denominator);
  const factor = w.dots === 0 ? rat(1) : w.dots === 1 ? rat(3, 2) : rat(7, 4);
  return mul(base, factor);
}

/** 単一の音符で書ける長さなら WrittenDuration を返す（連符なし）。 */
export function rationalToWritten(d: Rational): WrittenDuration | null {
  for (const denominator of DENOMINATORS) {
    for (const dots of [0, 1, 2] as const) {
      const w: WrittenDuration = { denominator, dots };
      if (eq(writtenToRational(w), d)) return w;
    }
  }
  return null;
}

/** 長い順にすべての単一記譜音価。 */
const ALL_WRITTEN: WrittenDuration[] = DENOMINATORS.flatMap((denominator) =>
  ([2, 1, 0] as const).map((dots) => ({ denominator, dots }) as WrittenDuration),
).sort((a, b) => {
  const x = writtenToRational(a);
  const y = writtenToRational(b);
  return x[0] * y[1] > y[0] * x[1] ? -1 : 1;
});

/**
 * 実時間長を、タイでつなぐ記譜音価の列へ分解する（貪欲法、付点なしを優先しない簡易版）。
 * 32分音符単位で割り切れない長さ（連符なしの 1/3 拍など）は null。
 * ※ 拍節を考慮した分解は MusicXML 変換器（Phase 2）で行う。
 */
export function decomposeDuration(d: Rational): WrittenDuration[] | null {
  const parts: WrittenDuration[] = [];
  let rest = d;
  let guard = 0;
  while (isPositive(rest)) {
    if (guard++ > 64) return null;
    const w = ALL_WRITTEN.find((c) => c.dots === 0 && ge(rest, writtenToRational(c)));
    if (!w) return null;
    parts.push(w);
    rest = sub(rest, writtenToRational(w));
  }
  return parts;
}

export function isNotatable(d: Rational): boolean {
  return decomposeDuration(d) !== null;
}

export function formatWritten(w: WrittenDuration): string {
  const names: Record<number, string> = { 1: '全', 2: '2分', 4: '4分', 8: '8分', 16: '16分', 32: '32分' };
  return `${w.dots === 1 ? '付点' : w.dots === 2 ? '複付点' : ''}${names[w.denominator]}`;
}

export { ALL_WRITTEN };
