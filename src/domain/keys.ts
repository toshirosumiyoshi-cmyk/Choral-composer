/**
 * 調号・主音・移動ドの計算。
 */
import { isAlter, midi, stepIndex, STEPS, type Alter, type Pitch, type Step } from './pitch';
import type { KeySignature } from './types';

const SHARP_ORDER: Step[] = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER: Step[] = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

/** 調号による各音名の alter。 */
export function keyAlter(step: Step, fifths: number): Alter {
  if (fifths > 0) {
    const n = Math.floor((fifths - 1) / 7) + (SHARP_ORDER.indexOf(step) < ((fifths - 1) % 7) + 1 ? 1 : 0);
    return Math.min(2, n) as Alter;
  }
  if (fifths < 0) {
    const f = -fifths;
    const n = Math.floor((f - 1) / 7) + (FLAT_ORDER.indexOf(step) < ((f - 1) % 7) + 1 ? 1 : 0);
    return Math.max(-2, -n) as Alter;
  }
  return 0;
}

/** 長調の主音（step/alter）。fifths=0→C、1→G、-1→F … */
export function majorTonic(fifths: number): { step: Step; alter: Alter } {
  // C から完全5度ずつ：step は4つ進む
  const idx = (((fifths * 4) % 7) + 7) % 7;
  const step = STEPS[idx]!;
  return { step, alter: keyAlter(step, fifths) };
}

/** 短調の主音（平行長調の6度）。 */
export function minorTonic(fifths: number): { step: Step; alter: Alter } {
  const maj = majorTonic(fifths);
  const step = STEPS[(stepIndex(maj.step) + 5) % 7]!;
  return { step, alter: keyAlter(step, fifths) };
}

export function keyTonic(k: KeySignature): { step: Step; alter: Alter } {
  return k.mode === 'major' ? majorTonic(k.fifths) : minorTonic(k.fifths);
}

/** 日本語の調名（例：ニ長調、嬰ヘ短調）。 */
const JA_STEP: Record<Step, string> = { C: 'ハ', D: 'ニ', E: 'ホ', F: 'ヘ', G: 'ト', A: 'イ', B: 'ロ' };
export function keyNameJa(k: KeySignature): string {
  const t = keyTonic(k);
  const prefix = t.alter === 1 ? '嬰' : t.alter === -1 ? '変' : t.alter === 2 ? '重嬰' : t.alter === -2 ? '重変' : '';
  return `${prefix}${JA_STEP[t.step]}${k.mode === 'major' ? '長調' : '短調'}`;
}

// ---------------------------------------------------------------- 移動ド

export type MinorBase = 'la' | 'do';

export const SOLFEGE = ['ド', 'レ', 'ミ', 'ファ', 'ソ', 'ラ', 'シ'] as const;

/**
 * 移動ドの音階定義。
 * - tonicStep/tonicAlter：階名「ド」の実音
 * - offsets：各階名の、主音を基準にした長音階からのずれ（ド基準短調では ミ♭ ラ♭ シ♭ = -1）
 * 長調・ラ基準短調は平行長調の「ド」を基準にし、offsets は全て 0。
 */
export interface MovableScale {
  readonly tonicStep: Step;
  readonly tonicAlter: Alter;
  readonly offsets: readonly number[];
  /** 長音階のアルター（主音の長調の調号による） */
  readonly majorFifths: number;
}

/** 長調の主音 step/alter から、その長調の fifths を求める。 */
export function fifthsOfMajor(step: Step, alter: Alter): number {
  for (let f = -14; f <= 14; f++) {
    const t = majorTonic(f);
    if (t.step === step && t.alter === alter) return f;
  }
  throw new Error('調が見つかりません');
}

export function movableScale(k: KeySignature, minorBase: MinorBase): MovableScale {
  if (k.mode === 'major' || minorBase === 'la') {
    const t = majorTonic(k.fifths);
    return { tonicStep: t.step, tonicAlter: t.alter, offsets: [0, 0, 0, 0, 0, 0, 0], majorFifths: k.fifths };
  }
  const t = minorTonic(k.fifths);
  // 同主長調（例：イ短調 → イ長調 = fifths+3）
  return { tonicStep: t.step, tonicAlter: t.alter, offsets: [0, 0, -1, 0, 0, -1, -1], majorFifths: fifthsOfMajor(t.step, t.alter) };
}

/** 階名（0..6）の実音の step と、音階上の alter。 */
export function degreeSpelling(scale: MovableScale, degree: number): { step: Step; alter: number } {
  const d = ((degree % 7) + 7) % 7;
  const step = STEPS[(stepIndex(scale.tonicStep) + d) % 7]!;
  return { step, alter: keyAlter(step, scale.majorFifths) + scale.offsets[d]! };
}

/**
 * 階名＋補正（半音、-2..+2）を実音の step/alter に解決。alter が ±2 を超えれば null。
 */
export function resolveDegree(scale: MovableScale, degree: number, delta: number): { step: Step; alter: Alter } | null {
  const s = degreeSpelling(scale, degree);
  const a = s.alter + delta;
  return isAlter(a) ? { step: s.step, alter: a } : null;
}

/** 実音の step がどの階名か（0..6）。 */
export function degreeOfStep(scale: MovableScale, step: Step): number {
  return (stepIndex(step) - stepIndex(scale.tonicStep) + 7) % 7;
}

/** 実音が階名に対して何半音ずれているか（表示用：ミ♭＝ミから -1）。offsets を含めない長音階基準。 */
export function solfegeLabel(scale: MovableScale, p: Pitch): string {
  const d = degreeOfStep(scale, p.step);
  const base = keyAlter(p.step, scale.majorFifths);
  const off = p.alter - base;
  const acc = off === 1 ? '♯' : off === -1 ? '♭' : off === 2 ? '𝄪' : off === -2 ? '𝄫' : '';
  return `${SOLFEGE[d]}${acc}`;
}

/** 隣り合う階名 d と d+1 の間が全音（派生音ボタンを置く）か。 */
export function isWholeStepAfter(scale: MovableScale, degree: number, octave = 4): boolean {
  const a = degreeSpelling(scale, degree);
  const b = degreeSpelling(scale, degree + 1);
  const pa = midi({ step: a.step, alter: 0, octave }) + a.alter;
  let pb = midi({ step: b.step, alter: 0, octave }) + b.alter;
  if (pb <= pa) pb += 12;
  return pb - pa >= 2;
}
