/**
 * 既約有理数。四分音符 = 1。
 * 分子は整数、分母は正の整数。すべての値は Number.isSafeInteger の範囲に限る。
 * 浮動小数点は表示・再生スケジューリングにのみ使う（toNumber）。
 */
export type Rational = readonly [number, number];

export class RationalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RationalError';
  }
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

export function lcm(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  const v = Math.abs((a / gcd(a, b)) * b);
  if (!Number.isSafeInteger(v)) throw new RationalError(`最小公倍数が安全な整数範囲を超えました: ${a}, ${b}`);
  return v;
}

function check(n: number): number {
  if (!Number.isSafeInteger(n)) throw new RationalError(`整数の安全範囲を超えました: ${n}`);
  return n;
}

/** 有理数を作る（自動的に約分・符号正規化）。 */
export function rat(num: number, den = 1): Rational {
  check(num);
  check(den);
  if (den === 0) throw new RationalError('分母が0です');
  if (den < 0) {
    num = -num;
    den = -den;
  }
  if (num === 0) return [0, 1];
  const g = gcd(num, den);
  return [num / g, den / g];
}

export const ZERO: Rational = [0, 1];
export const ONE: Rational = [1, 1];

export function add(a: Rational, b: Rational): Rational {
  const g = gcd(a[1], b[1]);
  const den = check((a[1] / g) * b[1]);
  return rat(check(a[0] * (den / a[1]) + b[0] * (den / b[1])), den);
}

export function sub(a: Rational, b: Rational): Rational {
  return add(a, [-b[0], b[1]]);
}

export function mul(a: Rational, b: Rational): Rational {
  const g1 = gcd(a[0], b[1]) || 1;
  const g2 = gcd(b[0], a[1]) || 1;
  return rat(check((a[0] / g1) * (b[0] / g2)), check((a[1] / g2) * (b[1] / g1)));
}

export function div(a: Rational, b: Rational): Rational {
  if (b[0] === 0) throw new RationalError('0で割りました');
  return mul(a, [b[1], b[0]]);
}

export function cmp(a: Rational, b: Rational): -1 | 0 | 1 {
  const l = a[0] * b[1];
  const r = b[0] * a[1];
  check(l);
  check(r);
  return l < r ? -1 : l > r ? 1 : 0;
}

export const eq = (a: Rational, b: Rational) => a[0] === b[0] && a[1] === b[1];
export const lt = (a: Rational, b: Rational) => cmp(a, b) < 0;
export const le = (a: Rational, b: Rational) => cmp(a, b) <= 0;
export const gt = (a: Rational, b: Rational) => cmp(a, b) > 0;
export const ge = (a: Rational, b: Rational) => cmp(a, b) >= 0;
export const min = (a: Rational, b: Rational) => (le(a, b) ? a : b);
export const max = (a: Rational, b: Rational) => (ge(a, b) ? a : b);
export const isZero = (a: Rational) => a[0] === 0;
export const isPositive = (a: Rational) => a[0] > 0;

export function toNumber(a: Rational): number {
  return a[0] / a[1];
}

/** "3/2" 形式。整数なら "3"。 */
export function format(a: Rational): string {
  return a[1] === 1 ? String(a[0]) : `${a[0]}/${a[1]}`;
}

export function parse(text: string): Rational {
  const m = /^\s*(-?\d+)(?:\s*\/\s*(\d+))?\s*$/.exec(text);
  if (!m) throw new RationalError(`有理数として解釈できません: ${text}`);
  return rat(Number(m[1]), m[2] ? Number(m[2]) : 1);
}

/** 値を grid の倍数に切り捨て（floor）。grid > 0 */
export function floorTo(a: Rational, grid: Rational): Rational {
  const q = div(a, grid);
  return mul(rat(Math.floor(q[0] / q[1])), grid);
}

/** 値を grid の倍数に四捨五入。 */
export function roundTo(a: Rational, grid: Rational): Rational {
  const q = div(a, grid);
  return mul(rat(Math.round(q[0] / q[1])), grid);
}

/** 型ガード兼検証（JSON 読み込み時）。 */
export function isRational(v: unknown): v is Rational {
  return (
    Array.isArray(v) &&
    v.length === 2 &&
    Number.isSafeInteger(v[0]) &&
    Number.isSafeInteger(v[1]) &&
    (v[1] as number) > 0 &&
    ((v[0] as number) === 0 ? v[1] === 1 : gcd(v[0] as number, v[1] as number) === 1)
  );
}
