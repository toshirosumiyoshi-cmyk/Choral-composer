/**
 * 音高（綴り付き）。内部は step/alter/octave（MusicXML と同じ、科学的オクターブ表記：ド4 = 中央ハ = MIDI 60）。
 * 12平均律の再生音高（MIDI番号）は導出値であり、綴りは保存する。
 */
export type Step = 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';
export type Alter = -2 | -1 | 0 | 1 | 2;
export interface Pitch {
  readonly step: Step;
  readonly alter: Alter;
  readonly octave: number;
}

export const STEPS: readonly Step[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const STEP_SEMITONES: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 固定ドの日本語音名。 */
export const FIXED_DO_NAMES: Record<Step, string> = {
  C: 'ド',
  D: 'レ',
  E: 'ミ',
  F: 'ファ',
  G: 'ソ',
  A: 'ラ',
  B: 'シ',
};

export const ALTER_SYMBOLS: Record<Alter, string> = { [-2]: '𝄫', [-1]: '♭', 0: '', 1: '♯', 2: '𝄪' } as Record<
  Alter,
  string
>;

export function isAlter(n: number): n is Alter {
  return n === -2 || n === -1 || n === 0 || n === 1 || n === 2;
}

export function isStep(s: unknown): s is Step {
  return typeof s === 'string' && (STEPS as readonly string[]).includes(s);
}

export function pitch(step: Step, alter: Alter, octave: number): Pitch {
  if (!Number.isInteger(octave) || octave < -1 || octave > 9) throw new Error(`オクターブが範囲外です: ${octave}`);
  return { step, alter, octave };
}

export function stepIndex(step: Step): number {
  return STEPS.indexOf(step);
}

/** 12平均律の音高（MIDI番号、ド4=60）。 */
export function midi(p: Pitch): number {
  return (p.octave + 1) * 12 + STEP_SEMITONES[p.step] + p.alter;
}

/** 幹音の通し番号（オクターブ×7＋音名位置）。 */
export function diatonicNumber(p: Pitch): number {
  return p.octave * 7 + stepIndex(p.step);
}

export function pitchEquals(a: Pitch, b: Pitch): boolean {
  return a.step === b.step && a.alter === b.alter && a.octave === b.octave;
}

/** 表示用 "ド♯4"。 */
export function formatPitch(p: Pitch): string {
  return `${FIXED_DO_NAMES[p.step]}${ALTER_SYMBOLS[p.alter]}${p.octave}`;
}

export function transposeOctave(p: Pitch, delta: number): Pitch {
  return pitch(p.step, p.alter, p.octave + delta);
}

export function withAlter(p: Pitch, alter: Alter): Pitch {
  return { ...p, alter };
}

/**
 * 異名同音への綴り替え：再生音高を保ったまま step を targetStep にする。
 * alter が ±2 に収まらなければ null。オクターブ境界（シ♯3 ↔ ド4 等）を正しく扱う。
 */
export function respell(p: Pitch, targetStep: Step): Pitch | null {
  const m = midi(p);
  // 候補オクターブを前後で探す
  for (const oct of [p.octave - 1, p.octave, p.octave + 1]) {
    const base = (oct + 1) * 12 + STEP_SEMITONES[targetStep];
    const alter = m - base;
    if (isAlter(alter)) return { step: targetStep, alter, octave: oct };
  }
  return null;
}

/** すべての異名同音の綴り（自身を含む）を音名順で返す。 */
export function enharmonicSpellings(p: Pitch): Pitch[] {
  return STEPS.map((s) => respell(p, s)).filter((x): x is Pitch => x !== null);
}

/**
 * 物理キーボード・相対テキスト入力用：step/alter を、参照音高に半音距離で最も近いオクターブに置く。
 * 同距離なら低い方。
 */
export function nearestPitch(step: Step, alter: Alter, reference: Pitch): Pitch {
  const ref = midi(reference);
  let best: Pitch | null = null;
  let bestDist = Infinity;
  for (let oct = reference.octave - 2; oct <= reference.octave + 2; oct++) {
    if (oct < -1 || oct > 9) continue;
    const cand: Pitch = { step, alter, octave: oct };
    const d = Math.abs(midi(cand) - ref);
    if (d < bestDist || (d === bestDist && best !== null && midi(cand) < midi(best))) {
      best = cand;
      bestDist = d;
    }
  }
  if (!best) throw new Error('候補音高が見つかりません');
  return best;
}

/** "C4", "F#5", "Bb3" 形式（デバッグ・テスト用）。 */
export function parseSpn(text: string): Pitch {
  const m = /^([A-G])(##|#|bb|b|n)?(-?\d)$/.exec(text);
  if (!m) throw new Error(`音高として解釈できません: ${text}`);
  const acc = m[2] ?? '';
  const alter = ({ '': 0, n: 0, '#': 1, '##': 2, b: -1, bb: -2 } as Record<string, Alter>)[acc] ?? 0;
  return pitch(m[1] as Step, alter, Number(m[3]));
}

/** parseSpn の逆（"C4"、"F#5"、"Bb3"）。 */
export function formatSpn(p: Pitch): string {
  const acc = ({ [-2]: 'bb', [-1]: 'b', 0: '', 1: '#', 2: '##' } as Record<number, string>)[p.alter] ?? '';
  return `${p.step}${acc}${p.octave}`;
}

/** 色相（仮案）：ド赤、レ橙、ミ黄、ファ青緑、ソ緑、ラ青、シ紫。 */
export const STEP_HUES: Record<Step, number> = { C: 0, D: 30, E: 52, F: 170, G: 120, A: 215, B: 275 };
