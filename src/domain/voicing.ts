/**
 * 四声配置（決定的）：候補を列挙 → 声域・指定構成音で絞る → 評価 → 並べる。
 * 同点は S, A, T, B の高い順で固定（毎回同じ結果）。
 * 評価は「任意の目安」であり、規則違反の候補も消さずに下位へ回すだけ。
 */
import { midi, parseSpn, type Pitch } from './pitch';
import type { ChordTone } from './harmony';

export type VoiceAssign = 'auto' | 'rest' | 0 | 1 | 2 | 3;

export interface VoiceRange {
  readonly low: Pitch;
  readonly high: Pitch;
}

/** 声域の既定値（合唱の一般的な範囲。Lane.range があればそちらを使う）。 */
export const DEFAULT_RANGES: Record<'S' | 'A' | 'T' | 'B', VoiceRange> = {
  S: { low: parseSpn('C4'), high: parseSpn('A5') },
  A: { low: parseSpn('G3'), high: parseSpn('D5') },
  T: { low: parseSpn('C3'), high: parseSpn('G4') },
  B: { low: parseSpn('E2'), high: parseSpn('D4') },
};

export interface VoicingInput {
  readonly tones: readonly ChordTone[];
  /** 0..3：バスに置く構成音（転回形）。 */
  readonly bassMember: number;
  /** S, A, T, B の順の声域。 */
  readonly ranges: readonly [VoiceRange, VoiceRange, VoiceRange, VoiceRange];
  /** S, A, T, B の直前の音（なければ null）。 */
  readonly previous: readonly [Pitch | null, Pitch | null, Pitch | null, Pitch | null];
  /** S, A, T の割当（B は bassMember）。 */
  readonly assign?: readonly [VoiceAssign, VoiceAssign, VoiceAssign];
  /** 導音のピッチクラス（重複を避ける）。 */
  readonly leadingPc?: number;
}

export interface Voicing {
  /** S, A, T, B（休符は null） */
  readonly pitches: readonly [Pitch | null, Pitch | null, Pitch | null, Pitch | null];
  readonly members: readonly [number | null, number | null, number | null, number | null];
  readonly score: number;
  /** 評価の内訳（表示用）。 */
  readonly notes: readonly string[];
}

function candidatesFor(tone: ChordTone, range: VoiceRange): Pitch[] {
  const out: Pitch[] = [];
  for (let oct = range.low.octave - 1; oct <= range.high.octave + 1; oct++) {
    const p: Pitch = { step: tone.step, alter: tone.alter, octave: oct };
    if (midi(p) >= midi(range.low) && midi(p) <= midi(range.high)) out.push(p);
  }
  return out;
}

function pc(p: Pitch): number {
  return ((midi(p) % 12) + 12) % 12;
}

/** 2声の進行が連続5度・8度（同方向）か。 */
function parallelPerfect(a0: Pitch, a1: Pitch, b0: Pitch, b1: Pitch): '5' | '8' | null {
  const m = [midi(a0), midi(a1), midi(b0), midi(b1)] as const;
  if (m[0] === m[1] && m[2] === m[3]) return null;
  const i0 = Math.abs(m[0] - m[2]) % 12;
  const i1 = Math.abs(m[1] - m[3]) % 12;
  if (i0 === 7 && i1 === 7 && m[0] !== m[1]) return '5';
  if (i0 === 0 && i1 === 0 && m[0] !== m[1]) return '8';
  return null;
}

export function voice(input: VoicingInput, limit = 24): Voicing[] {
  const { tones, ranges, previous } = input;
  const bassTone = tones[input.bassMember];
  if (!bassTone) return [];
  const assign = input.assign ?? (['auto', 'auto', 'auto'] as const);
  const options = (v: 0 | 1 | 2): (ChordTone | null)[] => {
    const a = assign[v];
    if (a === 'rest') return [null];
    if (a === 'auto') return [...tones];
    const t = tones[a];
    return t ? [t] : [];
  };
  const bassCands = candidatesFor(bassTone, ranges[3]);
  const results: Voicing[] = [];
  const seventh = tones.length === 4;
  for (const b of bassCands) {
    for (const tt of options(2)) {
      for (const t of tt ? candidatesFor(tt, ranges[2]) : [null]) {
        if (t && midi(t) < midi(b)) continue;
        for (const at of options(1)) {
          for (const a of at ? candidatesFor(at, ranges[1]) : [null]) {
            if (a && t && midi(a) < midi(t)) continue;
            if (a && midi(a) < midi(b)) continue;
            for (const st of options(0)) {
              for (const s of st ? candidatesFor(st, ranges[0]) : [null]) {
                const lower = [a, t, b].find((x) => x !== null) ?? null;
                if (s && lower && midi(s) < midi(lower)) continue;
                const pitches = [s, a, t, b] as const;
                const members = [st?.member ?? null, at?.member ?? null, tt?.member ?? null, bassTone.member] as const;
                // 声部間の間隔：S-A、A-T は1オクターブ以内
                if (s && a && midi(s) - midi(a) > 12) continue;
                if (a && t && midi(a) - midi(t) > 12) continue;
                if (t && midi(t) - midi(b) > 24) continue;
                const present = new Set(members.filter((x): x is number => x !== null));
                const notes: string[] = [];
                let score = 0;
                // 構成音の欠落：七の和音の第5音は省略可（根音重複）
                for (const tone of tones) {
                  if (present.has(tone.member)) continue;
                  if (seventh && tone.member === 2) {
                    score += 3;
                    notes.push('第5音省略');
                  } else {
                    score += 40;
                    notes.push(`${['根音', '第3音', '第5音', '第7音'][tone.member]}がない`);
                  }
                }
                const count = (mem: number) => members.filter((x) => x === mem).length;
                if (count(1) > 1) {
                  score += 6;
                  notes.push('第3音重複');
                }
                if (count(2) > 1) score += 2;
                if (seventh && count(3) > 1) {
                  score += 30;
                  notes.push('第7音重複');
                }
                if (input.leadingPc !== undefined) {
                  const lt = pitches.filter((p) => p && pc(p) === input.leadingPc).length;
                  if (lt > 1) {
                    score += 30;
                    notes.push('導音重複');
                  }
                }
                // 直前からの動き（滑らかさ）と連続5度・8度
                for (let v = 0; v < 4; v++) {
                  const p = pitches[v];
                  const q = previous[v];
                  if (p && q) score += Math.abs(midi(p) - midi(q)) * 0.5;
                  else if (p) score += Math.abs(midi(p) - (midi(ranges[v]!.low) + midi(ranges[v]!.high)) / 2) * 0.25;
                }
                for (let i = 0; i < 4; i++) {
                  for (let j = i + 1; j < 4; j++) {
                    const a0 = previous[i];
                    const b0 = previous[j];
                    const a1 = pitches[i];
                    const b1 = pitches[j];
                    if (!a0 || !b0 || !a1 || !b1) continue;
                    const par = parallelPerfect(a0, a1, b0, b1);
                    if (par) {
                      score += 25;
                      notes.push(`連続${par}度（${'SATB'[i]}-${'SATB'[j]}）`);
                    }
                  }
                }
                results.push({ pitches, members, score: Math.round(score * 100) / 100, notes });
              }
            }
          }
        }
      }
    }
  }
  results.sort((x, y) => {
    if (x.score !== y.score) return x.score - y.score;
    for (let v = 0; v < 4; v++) {
      const a = x.pitches[v] ? midi(x.pitches[v]!) : -1;
      const b = y.pitches[v] ? midi(y.pitches[v]!) : -1;
      if (a !== b) return b - a;
    }
    return 0;
  });
  return results.slice(0, limit);
}
