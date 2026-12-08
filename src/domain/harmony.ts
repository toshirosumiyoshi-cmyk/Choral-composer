/**
 * 和音の構成音（綴り付き）と芸大式ラベル。
 * - 長調：長音階上に3度を積む。短調：自然短音階が基本。Ⅴの長三和音などは和音種で明示する（推定しない）。
 * - 副属和音（appliedTo）：適用先の度数の音を主音とする調（その和音が長三和音なら長調、短三和音なら短調）で数える。
 * - 借用（borrowed）：同主調の調号で数える。
 */
import { keyAlter, keyTonic, majorTonic } from './keys';
import { isAlter, stepIndex, STEPS, type Alter, type Step } from './pitch';
import type { ChordSpec, KeySignature, SeventhQuality, TriadQuality } from './types';

export interface ChordTone {
  readonly step: Step;
  readonly alter: Alter;
  /** 0=根音, 1=第3音, 2=第5音, 3=第7音 */
  readonly member: number;
}

const NATURAL_SEMIS: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const MEMBER_NAMES = ['根音', '第3音', '第5音', '第7音'] as const;
export const ROMAN = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ', 'Ⅶ'] as const;

/** 半音数（根音から）：[第3音, 第5音, 第7音?] */
const TRIAD_INTERVALS: Record<Exclude<TriadQuality, 'auto'>, [number, number]> = {
  major: [4, 7],
  minor: [3, 7],
  diminished: [3, 6],
  augmented: [4, 8],
};
const SEVENTH_INTERVALS: Record<Exclude<SeventhQuality, 'auto'>, [number, number, number]> = {
  dominant: [4, 7, 10],
  major7: [4, 7, 11],
  minor7: [3, 7, 10],
  'half-diminished': [3, 6, 10],
  diminished7: [3, 6, 9],
};

export const TRIAD_LABELS: Record<TriadQuality, string> = { auto: '調のまま', major: '長', minor: '短', diminished: '減', augmented: '増' };
export const SEVENTH_LABELS: Record<SeventhQuality, string> = {
  auto: '調のまま',
  dominant: '属七',
  major7: '長七',
  minor7: '短七',
  'half-diminished': '導七（半減）',
  diminished7: '減七',
};

function fifthsOfMajorTonic(step: Step, alter: Alter): number | null {
  for (let f = -14; f <= 14; f++) {
    const t = majorTonic(f);
    if (t.step === step && t.alter === alter) return f;
  }
  return null;
}

/** 根音から step 方向に n 度上の音を、指定半音数になるよう綴る。 */
function spellAbove(root: { step: Step; alter: number }, steps: number, semis: number): { step: Step; alter: number } {
  const step = STEPS[(stepIndex(root.step) + steps) % 7]!;
  const natural = (NATURAL_SEMIS[step] - NATURAL_SEMIS[root.step] + 12) % 12;
  return { step, alter: root.alter + semis - natural };
}

/** 和音を数える調（副属・借用を反映した調号と主音）。 */
function effectiveKey(key: KeySignature, spec: ChordSpec): { fifths: number; mode: 'major' | 'minor'; tonic: { step: Step; alter: Alter } } | null {
  let fifths = spec.borrowed ? (key.mode === 'major' ? key.fifths - 3 : key.fifths + 3) : key.fifths;
  let mode: 'major' | 'minor' = spec.borrowed ? (key.mode === 'major' ? 'minor' : 'major') : key.mode;
  if (spec.appliedTo && spec.appliedTo !== 1) {
    const base = keyTonic({ fifths, mode });
    const tStep = STEPS[(stepIndex(base.step) + spec.appliedTo - 1) % 7]!;
    const tAlter = keyAlter(tStep, fifths);
    // 適用先の三和音（調のまま）が短三和音なら短調、そうでなければ長調
    const third = STEPS[(stepIndex(tStep) + 2) % 7]!;
    const semis = (NATURAL_SEMIS[third] + keyAlter(third, fifths) - NATURAL_SEMIS[tStep] - tAlter + 24) % 12;
    const f = fifthsOfMajorTonic(tStep, tAlter);
    if (f === null) return null;
    mode = semis === 3 ? 'minor' : 'major';
    fifths = mode === 'minor' ? f - 3 : f;
    return { fifths, mode, tonic: { step: tStep, alter: tAlter } };
  }
  return { fifths, mode, tonic: keyTonic({ fifths, mode }) };
}

/** 構成音（根音から順）。綴りが ±2 を超えれば null。 */
export function chordTones(key: KeySignature, spec: ChordSpec): ChordTone[] | null {
  if (spec.degree < 1 || spec.degree > 7) return null;
  const ek = effectiveKey(key, spec);
  if (!ek) return null;
  const rootStep = STEPS[(stepIndex(ek.tonic.step) + spec.degree - 1) % 7]!;
  const root = { step: rootStep, alter: keyAlter(rootStep, ek.fifths) as number };
  // 短調のⅦを減三和音・減七・導七で指定したら、根音は導音（自然短音階の第7音を半音上げる）
  const leadingQuality = spec.seventh
    ? spec.seventhQuality === 'diminished7' || spec.seventhQuality === 'half-diminished'
    : spec.triad === 'diminished';
  if (ek.mode === 'minor' && spec.degree === 7 && leadingQuality) root.alter += 1;
  const count = spec.seventh ? 4 : 3;
  const raw: { step: Step; alter: number }[] = [root];
  if (spec.seventh && spec.seventhQuality !== 'auto') {
    const iv = SEVENTH_INTERVALS[spec.seventhQuality];
    raw.push(spellAbove(root, 2, iv[0]), spellAbove(root, 4, iv[1]), spellAbove(root, 6, iv[2]));
  } else {
    const auto = (steps: number) => {
      const s = STEPS[(stepIndex(rootStep) + steps) % 7]!;
      return { step: s, alter: keyAlter(s, ek.fifths) as number };
    };
    if (spec.triad !== 'auto') {
      const iv = TRIAD_INTERVALS[spec.triad];
      raw.push(spellAbove(root, 2, iv[0]), spellAbove(root, 4, iv[1]));
    } else raw.push(auto(2), auto(4));
    if (spec.seventh) raw.push(auto(6));
  }
  const out: ChordTone[] = [];
  for (let i = 0; i < count; i++) {
    const r = raw[i]!;
    if (!isAlter(r.alter)) return null;
    out.push({ step: r.step, alter: r.alter, member: i });
  }
  return out;
}

const SUP = ['', '¹', '²', '³'];

/** 芸大式に近いラベル（例：Ⅴ₇、Ⅰ¹、Ⅴ/Ⅴ、○Ⅳ）。手で直せる前提の既定値。 */
export function chordLabel(spec: ChordSpec): string {
  let s = ROMAN[spec.degree - 1] ?? '?';
  if (spec.seventh) s += '₇';
  if (spec.inversion > 0) s += SUP[spec.inversion] ?? '';
  if (spec.appliedTo && spec.appliedTo !== 1) s += `/${ROMAN[spec.appliedTo - 1]}`;
  if (spec.borrowed) s = `○${s}`;
  return s;
}

/** 和音を構成する音のピッチクラス（0..11）。 */
export function pitchClass(step: Step, alter: number): number {
  return (((NATURAL_SEMIS[step] + alter) % 12) + 12) % 12;
}

/** 調の導音のピッチクラス（短調は和声的短音階の導音）。 */
export function leadingTonePc(key: KeySignature): number {
  const t = keyTonic(key);
  return (pitchClass(t.step, t.alter) + 11) % 12;
}

export const DEFAULT_CHORD: ChordSpec = { degree: 1, seventh: false, triad: 'auto', seventhQuality: 'auto', inversion: 0 };

/**
 * 度数を選んだときの和音種の既定（UI 用。表示して変更できる）。
 * 短調のⅤ・Ⅶ、副属和音は和声的に使う形（長三和音・属七／減三和音・減七）を初期値にする。
 */
export function defaultQualities(key: KeySignature, degree: number, applied: boolean): { triad: TriadQuality; seventhQuality: SeventhQuality } {
  if (applied || (key.mode === 'minor' && degree === 5)) return { triad: 'major', seventhQuality: 'dominant' };
  if (key.mode === 'minor' && degree === 7) return { triad: 'diminished', seventhQuality: 'diminished7' };
  return { triad: 'auto', seventhQuality: 'auto' };
}
