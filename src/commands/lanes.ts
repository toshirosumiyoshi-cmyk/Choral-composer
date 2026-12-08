/**
 * 声部（レーン）の追加・削除（仕様 §8）。
 * - 合唱の divisi：同じパート・同じ譜表に独立レーン（S.2 など）を足す。独立したリズムと歌詞を持てる。
 * - ピアノの独立 voice：右手・左手それぞれに声部（PR.2 など）を足す。
 * - 追加レーンは MusicXML では同じ譜表の別 voice。音のない小節は出力しない（空欄扱いにしない）。
 * - 各譜表の最初のレーン（主レーン）は削除できない。
 */
import type { Id, Lane, Project } from '../domain/types';
import { fail, type CommandResult } from './result';

/** パート・譜表ごとの主レーン（voice が最小）か。 */
export function isPrimaryLane(p: Project, lane: Lane): boolean {
  return !p.lanes.some((l) => l.partId === lane.partId && l.staff === lane.staff && l.voice < lane.voice);
}

export function addLane(p: Project, baseLaneId: Id): CommandResult<{ laneId: Id }> {
  const base = p.lanes.find((l) => l.id === baseLaneId);
  if (!base) return fail('lane', 'レーンがありません');
  const part = p.parts.find((x) => x.id === base.partId)!;
  const siblings = p.lanes.filter((l) => l.partId === base.partId && l.staff === base.staff);
  const primary = siblings.reduce((a, b) => (b.voice < a.voice ? b : a));
  if (siblings.length >= 4) return fail('lane.max', `${primary.name} の声部は4つまでです`);
  const usedVoices = new Set(p.lanes.filter((l) => l.partId === base.partId).map((l) => l.voice));
  // ピアノは譜表1が voice 1〜4、譜表2が 5〜8（MusicXML の慣習）
  const lo = part.kind === 'piano' ? (base.staff - 1) * 4 + 1 : 1;
  let voice = lo;
  while (usedVoices.has(voice)) voice++;
  let n = siblings.length + 1;
  const ids = new Set(p.lanes.map((l) => l.id));
  while (ids.has(`${primary.id}.${n}`)) n++;
  const id = `${primary.id}.${n}`;
  const name = part.kind === 'piano' ? `${primary.name}${n}` : `${primary.name}.${n}`;
  const lane: Lane = { ...primary, id, name, voice };
  const lastIdx = Math.max(...siblings.map((s) => p.lanes.indexOf(s)));
  const lanes = [...p.lanes.slice(0, lastIdx + 1), lane, ...p.lanes.slice(lastIdx + 1)];
  return { ok: true, project: { ...p, lanes }, laneId: id, notes: [`${name} を追加しました（音のない小節は出力しません）`] };
}

export function removeLane(p: Project, laneId: Id, opts: { force?: boolean } = {}): CommandResult {
  const lane = p.lanes.find((l) => l.id === laneId);
  if (!lane) return fail('lane', 'レーンがありません');
  if (isPrimaryLane(p, lane)) return fail('lane.primary', `${lane.name} は基本の声部なので削除できません`);
  const evIds = new Set(Object.values(p.events).filter((e) => e.laneId === laneId).map((e) => e.id));
  if (evIds.size > 0 && !opts.force) return fail('lane.events', `${lane.name} の ${evIds.size} 個の音・休符も削除します。よろしいですか？`, true);
  const events = Object.fromEntries(Object.entries(p.events).filter(([k]) => !evIds.has(k)));
  return {
    ok: true,
    project: {
      ...p,
      lanes: p.lanes.filter((l) => l.id !== laneId),
      events,
      ties: p.ties.filter((t) => !evIds.has(t.from) && !evIds.has(t.to)),
      slurs: p.slurs.filter((s) => !evIds.has(s.start) && !evIds.has(s.end)),
      lyrics: p.lyrics.filter((l) => !evIds.has(l.noteId)),
      tuplets: p.tuplets.filter((t) => t.laneId !== laneId),
      directions: p.directions.filter((d) => d.target !== laneId),
    },
    notes: [`${lane.name} を削除しました`],
  };
}
