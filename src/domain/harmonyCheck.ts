/**
 * 和声の任意警告（芸大式和声の基本的な規則）。作曲の選択を止めるものではなく、知らせるだけ。
 *
 * 判定の対象と限界（誤警告を避けるための条件）：
 * - 時点：S/A/T/B のいずれかで発音が始まる時刻。各時点で鳴っている音（休符・空欄は対象外）を比べる。
 * - 連続5度・8度：2声が両方とも音を変え、前後とも完全5度（または8度・同度、複音程を含む）。
 *   同方向を「連続」、反行を「反行の連続」として区別する。片方が保持（同音）なら対象外。
 *   増5度→完全5度など音程の種類が変わるものは対象外（半音数で判定）。
 * - 並達5度・8度：外声（S-B）が同方向に進んで完全5度・8度に入り、ソプラノが跳躍（3半音以上）した場合のみ。
 * - 声部の交差：同時点で下の声部が上の声部より高い。
 * - 間隔：S-A、A-T が1オクターブを超える（T-B は対象外）。
 * - 声域：レーンの声域（なければ既定値）の外。
 * - 導音の重複：調の導音（短調は和声的短音階の導音）が2声以上。
 * - 和声ラベルとの不一致：構造化ラベルの構成音以外の音、または欠けた構成音（第5音の省略は許容）。
 * 経過音・刺繍音などの非和声音も区別せず判定するため、細かい音価の動きでは警告が増える。
 */
import { chordTones, leadingTonePc, pitchClass } from './harmony';
import { computeMeasures, measureAt } from './measures';
import { eventEnd, laneEvents } from './project';
import { cmp, le, lt, type Rational } from './rational';
import { formatPitch, midi, type Pitch } from './pitch';
import type { Id, NoteEvent, Project } from './types';
import { DEFAULT_RANGES, type VoiceRange } from './voicing';

export type HarmonyRule = 'parallel5' | 'parallel8' | 'contrary5' | 'contrary8' | 'hidden' | 'crossing' | 'spacing' | 'range' | 'leading' | 'label';

export const RULE_NAMES: Record<HarmonyRule, string> = {
  parallel5: '連続5度',
  parallel8: '連続8度',
  contrary5: '反行の連続5度',
  contrary8: '反行の連続8度',
  hidden: '並達',
  crossing: '声部の交差',
  spacing: '間隔',
  range: '声域',
  leading: '導音の重複',
  label: '和声ラベルと不一致',
};

export interface HarmonyWarning {
  readonly rule: HarmonyRule;
  readonly time: Rational;
  readonly message: string;
  readonly eventIds: readonly Id[];
}

const NAMES = ['S', 'A', 'T', 'B'];

function soundingAt(p: Project, laneId: Id, t: Rational): NoteEvent | null {
  const e = laneEvents(p, laneId).find((x) => le(x.onset, t) && lt(t, eventEnd(x)));
  return e && e.kind === 'note' ? e : null;
}

/** satb：S, A, T, B のレーン ID（存在するもののみ）。 */
export function checkHarmony(p: Project, satb: readonly Id[], rules?: ReadonlySet<HarmonyRule>): HarmonyWarning[] {
  const on = (r: HarmonyRule) => !rules || rules.has(r);
  const lanes = satb.slice(0, 4);
  const out: HarmonyWarning[] = [];
  const times = new Map<string, Rational>();
  for (const l of lanes) for (const e of laneEvents(p, l)) times.set(`${e.onset[0]}/${e.onset[1]}`, e.onset);
  const sorted = [...times.values()].sort(cmp);
  const measures = computeMeasures(p);
  const ranges: VoiceRange[] = lanes.map((id, i) => {
    const lane = p.lanes.find((l) => l.id === id);
    return lane?.range ?? DEFAULT_RANGES[(NAMES[i] ?? 'S') as 'S' | 'A' | 'T' | 'B'];
  });

  let prev: (NoteEvent | null)[] | null = null;
  for (const t of sorted) {
    const cur = lanes.map((l) => soundingAt(p, l, t));
    const key = measureAt(measures, t)?.key;
    // 同時点の規則
    for (let i = 0; i < cur.length; i++) {
      const a = cur[i];
      if (!a) continue;
      if (on('range') && (midi(a.pitch) < midi(ranges[i]!.low) || midi(a.pitch) > midi(ranges[i]!.high)) && lt(a.onset, t) === false)
        out.push({ rule: 'range', time: t, message: `${NAMES[i]} が声域外です（${formatPitch(a.pitch)}）`, eventIds: [a.id] });
      for (let j = i + 1; j < cur.length; j++) {
        const b = cur[j];
        if (!b) continue;
        if (on('crossing') && midi(b.pitch) > midi(a.pitch))
          out.push({ rule: 'crossing', time: t, message: `${NAMES[i]} と ${NAMES[j]} が交差しています`, eventIds: [a.id, b.id] });
        if (on('spacing') && j === i + 1 && j <= 2 && midi(a.pitch) - midi(b.pitch) > 12)
          out.push({ rule: 'spacing', time: t, message: `${NAMES[i]} と ${NAMES[j]} の間隔が1オクターブを超えています`, eventIds: [a.id, b.id] });
      }
    }
    if (key && on('leading')) {
      const ltPc = leadingTonePc(key);
      const hits = cur.filter((e): e is NoteEvent => !!e && pitchClass(e.pitch.step, e.pitch.alter) === ltPc);
      if (hits.length > 1) out.push({ rule: 'leading', time: t, message: '導音が重複しています', eventIds: hits.map((e) => e.id) });
    }
    // 進行の規則
    if (prev) {
      for (let i = 0; i < cur.length; i++) {
        for (let j = i + 1; j < cur.length; j++) {
          const a0 = prev[i];
          const b0 = prev[j];
          const a1 = cur[i];
          const b1 = cur[j];
          if (!a0 || !b0 || !a1 || !b1) continue;
          const ma = [midi(a0.pitch), midi(a1.pitch)] as const;
          const mb = [midi(b0.pitch), midi(b1.pitch)] as const;
          const da = ma[1] - ma[0];
          const db = mb[1] - mb[0];
          if (da === 0 || db === 0) continue; // 保持・同音反復は対象外
          const i0 = Math.abs(ma[0] - mb[0]) % 12;
          const i1 = Math.abs(ma[1] - mb[1]) % 12;
          const same = Math.sign(da) === Math.sign(db);
          const pair = `${NAMES[i]}-${NAMES[j]}`;
          const ids = [a0.id, a1.id, b0.id, b1.id];
          if (i0 === 7 && i1 === 7) {
            const r: HarmonyRule = same ? 'parallel5' : 'contrary5';
            if (on(r)) out.push({ rule: r, time: t, message: `${RULE_NAMES[r]}（${pair}）`, eventIds: ids });
          } else if (i0 === 0 && i1 === 0) {
            const r: HarmonyRule = same ? 'parallel8' : 'contrary8';
            if (on(r)) out.push({ rule: r, time: t, message: `${RULE_NAMES[r]}（${pair}）`, eventIds: ids });
          } else if (on('hidden') && i === 0 && j === cur.length - 1 && cur.length === 4 && same && (i1 === 7 || i1 === 0) && Math.abs(da) >= 3) {
            out.push({ rule: 'hidden', time: t, message: `並達${i1 === 7 ? '5' : '8'}度（外声、ソプラノが跳躍）`, eventIds: ids });
          }
        }
      }
    }
    prev = cur;
  }

  // 和声ラベル（構造化されたもの）との照合
  if (on('label')) {
    for (const h of p.harmonies) {
      if (!h.chord) continue;
      const key = measureAt(measures, h.time)?.key;
      if (!key) continue;
      const tones = chordTones(key, h.chord);
      if (!tones) continue;
      const cur = lanes.map((l) => soundingAt(p, l, h.time)).filter((e): e is NoteEvent => !!e);
      if (cur.length === 0) continue;
      const want = new Map(tones.map((x) => [pitchClass(x.step, x.alter), x.member]));
      const extra = cur.filter((e) => !want.has(pitchClass(e.pitch.step, e.pitch.alter)));
      const have = new Set(cur.map((e) => pitchClass(e.pitch.step, e.pitch.alter)));
      const missing = [...want.entries()].filter(([pcv, mem]) => !have.has(pcv) && !(mem === 2 && tones.length === 4) && !(mem === 2 && cur.length < 4));
      if (extra.length > 0 || missing.length > 0) {
        const parts: string[] = [];
        if (extra.length > 0) parts.push(`構成音でない音 ${extra.map((e) => formatPitch(e.pitch)).join('・')}`);
        if (missing.length > 0) parts.push(`${missing.map(([, m]) => ['根音', '第3音', '第5音', '第7音'][m]).join('・')}がない`);
        out.push({ rule: 'label', time: h.time, message: `「${h.label}」と不一致：${parts.join('、')}`, eventIds: extra.map((e) => e.id) });
      }
    }
  }
  return out.sort((a, b) => cmp(a.time, b.time));
}

export function pitchesOf(evs: readonly (NoteEvent | null)[]): (Pitch | null)[] {
  return evs.map((e) => e?.pitch ?? null);
}
