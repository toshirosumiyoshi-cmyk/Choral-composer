/**
 * 範囲操作：移動、左端の伸縮、範囲選択、コピー/切取/貼付。
 * 原則：固定時間。衝突は拒否し、「置換」を明示したときだけ既存音を消して上書きする。
 * 移動は ID を保持、コピーは新しい ID を発行して範囲内の関係（タイ・スラー・歌詞）を再マップする。
 */
import { eventEnd, eventsOverlapping, laneEvents, newId } from '../domain/project';
import { add, eq, gt, isPositive, le, lt, sub, ZERO, type Rational } from '../domain/rational';
import { pitchEquals, type Pitch } from '../domain/pitch';
import type { Id, Lyric, Mark, MusicEvent, Project, SlurSpan, TieEdge, TupletGroup } from '../domain/types';
import { tupletEnd, tupletMembers, tupletProblems, tupletsOverlapping } from '../domain/tuplets';
import { ensureLength, inTuplet } from './edit';
import { fail, type CommandResult } from './result';

export interface Range {
  /** 表示順で連続するレーン。 */
  readonly laneIds: readonly Id[];
  readonly start: Rational;
  readonly end: Rational;
}

/** 範囲内（開始位置が [start,end) にある）のイベント。 */
export function eventsInRange(p: Project, r: Range): MusicEvent[] {
  return r.laneIds.flatMap((l) => laneEvents(p, l).filter((e) => le(r.start, e.onset) && lt(e.onset, r.end)));
}

/** 成り立たなくなったタイ・スラーを外す（移動・伸縮の後始末）。 */
function pruneRelations(p: Project): { project: Project; removed: number } {
  const ties = p.ties.filter((t) => {
    const a = p.events[t.from];
    const b = p.events[t.to];
    return (
      a?.kind === 'note' && b?.kind === 'note' && a.laneId === b.laneId && eq(eventEnd(a), b.onset) && pitchEquals(a.pitch, b.pitch)
    );
  });
  const slurs = p.slurs.filter((s) => {
    const a = p.events[s.start];
    const b = p.events[s.end];
    return a && b && !gt(a.onset, b.onset);
  });
  const removed = p.ties.length - ties.length + (p.slurs.length - slurs.length);
  return { project: removed > 0 ? { ...p, ties, slurs } : p, removed };
}

function laneShift(p: Project, laneId: Id, delta: number): Id | null {
  const ids = p.lanes.map((l) => l.id);
  const i = ids.indexOf(laneId);
  const j = i + delta;
  return i < 0 || j < 0 || j >= ids.length ? null : ids[j]!;
}

/** 重音の例外を考慮した衝突判定。 */
function collides(p: Project, ev: MusicEvent, exclude: ReadonlySet<Id>): MusicEvent[] {
  return eventsOverlapping(p, ev.laneId, ev.onset, eventEnd(ev), exclude).filter(
    (o) =>
      !(
        ev.kind === 'note' &&
        o.kind === 'note' &&
        ev.chordGroupId !== undefined &&
        ev.chordGroupId === o.chordGroupId &&
        eq(ev.onset, o.onset) &&
        eq(ev.duration, o.duration)
      ),
  );
}

function removeIds(p: Project, ids: ReadonlySet<Id>): Project {
  const events: Record<Id, MusicEvent> = {};
  for (const [k, e] of Object.entries(p.events)) if (!ids.has(k)) events[k] = e;
  return {
    ...p,
    events,
    ties: p.ties.filter((t) => !ids.has(t.from) && !ids.has(t.to)),
    slurs: p.slurs.filter((s) => !ids.has(s.start) && !ids.has(s.end)),
    lyrics: p.lyrics
      .filter((l) => !ids.has(l.noteId))
      .map((l) => (l.extendTo?.some((x) => ids.has(x)) ? { ...l, extendTo: l.extendTo.filter((x) => !ids.has(x)) } : l)),
  };
}

export interface PlaceOptions {
  /** 衝突する既存音を削除して上書きする（明示的な置換）。 */
  replace?: boolean;
}

/**
 * 置き場所の検査と配置（移動・貼付で共通）。placed は配置後のイベント（ID 決定済み）。
 * exclude は衝突判定から除くID（移動元）。
 */
function place(base: Project, placed: MusicEvent[], exclude: ReadonlySet<Id>, opts: PlaceOptions): CommandResult<{ replaced: number }> {
  for (const e of placed) if (lt(e.onset, ZERO)) return fail('range.onset', '曲の先頭より前には置けません');
  const placedIds = new Set(placed.map((e) => e.id));
  const hits = new Map<Id, MusicEvent>();
  for (const e of placed) for (const h of collides(base, e, exclude)) if (!placedIds.has(h.id)) hits.set(h.id, h);
  if (hits.size > 0 && !opts.replace) return fail('collision', `移動先・貼付先に既存の音が${hits.size}個あります`, true);
  let p = hits.size > 0 ? removeIds(base, new Set(hits.keys())) : base;
  const events = { ...p.events };
  for (const e of placed) events[e.id] = e;
  p = { ...p, events };
  const end = placed.reduce<Rational>((m, e) => (gt(eventEnd(e), m) ? eventEnd(e) : m), ZERO);
  p = ensureLength(p, end);
  return { ok: true, project: p, replaced: hits.size };
}

/** 選択イベントを時間・レーン方向に移動（ID保持、相対位置と長さを維持）。 */
export function moveEvents(p: Project, ids: readonly Id[], deltaT: Rational, laneDelta: number, opts: PlaceOptions = {}): CommandResult {
  const evs = ids.map((id) => p.events[id]).filter((e): e is MusicEvent => !!e);
  if (evs.length === 0) return fail('missing', '移動する対象がありません');
  if (eq(deltaT, ZERO) && laneDelta === 0) return { ok: true, project: p };
  const moved: MusicEvent[] = [];
  for (const e of evs) {
    const lane = laneShift(p, e.laneId, laneDelta);
    if (!lane) return fail('range.lane', 'レーンの外には移動できません');
    moved.push({ ...e, laneId: lane, onset: add(e.onset, deltaT) });
  }
  // 連符：全部の音が選ばれていれば枠ごと動かす。一部だけは不可
  const idSet = new Set(evs.map((e) => e.id));
  const tupletIds = new Set(evs.flatMap((e) => e.tupletIds ?? []));
  const movedTuplets: TupletGroup[] = [];
  for (const tid of tupletIds) {
    const t = p.tuplets.find((x) => x.id === tid)!;
    if (tupletMembers(p, t).some((m) => !idSet.has(m.id))) return fail('tuplet.partial', '連符は全部の音をまとめて選んで移動してください');
    movedTuplets.push({ ...t, laneId: laneShift(p, t.laneId, laneDelta)!, onset: add(t.onset, deltaT) });
  }
  const base = { ...p, tuplets: p.tuplets.filter((t) => !tupletIds.has(t.id)) };
  const r = place(base, moved, idSet, opts);
  if (!r.ok) return r;
  const withT = { ...r.project, tuplets: [...r.project.tuplets, ...movedTuplets] };
  const tp = tupletProblems(withT);
  if (tp.length > 0) return fail(tp[0]!.code, `移動できません：${tp[0]!.message}`);
  const pr = pruneRelations(withT);
  const notes = [
    ...(r.replaced > 0 ? [`${r.replaced}個の音を置き換えました`] : []),
    ...(pr.removed > 0 ? [`範囲外とのタイ・スラーを${pr.removed}個外しました`] : []),
  ];
  return { ok: true, project: pr.project, ...(notes.length ? { notes } : {}) };
}

/** 左端（開始位置）の伸縮。終端は固定。延長は空いている範囲に限る。 */
export function resizeStart(p: Project, id: Id, newOnset: Rational): CommandResult {
  const e = p.events[id];
  if (!e) return fail('missing', `イベントがありません: ${id}`);
  if (lt(newOnset, ZERO)) return fail('onset', '曲の先頭より前には伸ばせません');
  if (inTuplet(e)) return fail('tuplet.locked', '連符の中の音は伸縮できません（連符を解除してから操作してください）');
  if (tupletsOverlapping(p, e.laneId, newOnset, e.onset).length > 0) return fail('tuplet.collision', '連符の区間には伸ばせません');
  const end = eventEnd(e);
  const duration = sub(end, newOnset);
  if (!isPositive(duration)) return fail('duration', '長さが0以下になります');
  if (lt(newOnset, e.onset) && eventsOverlapping(p, e.laneId, newOnset, e.onset, new Set([id])).length > 0)
    return fail('collision', '延長先に他の音があります');
  const { written: _w, ...rest } = e;
  void _w;
  const next = { ...p, events: { ...p.events, [id]: { ...rest, onset: newOnset, duration } as MusicEvent } };
  const pr = pruneRelations(next);
  return { ok: true, project: pr.project, ...(pr.removed > 0 ? { notes: ['開始位置の変更でタイを外しました'] } : {}) };
}

// ---------------------------------------------------------------- clipboard

export interface ClipEvent {
  readonly oldId: Id;
  readonly laneOffset: number;
  /** 範囲開始からの相対位置。 */
  readonly onset: Rational;
  readonly duration: Rational;
  readonly kind: 'note' | 'rest';
  readonly pitch?: Pitch;
  readonly chordGroupId?: Id;
  readonly marks?: readonly Mark[];
  readonly tupletId?: Id;
}

export interface ClipTuplet {
  readonly oldId: Id;
  readonly laneOffset: number;
  readonly onset: Rational;
  readonly duration: Rational;
  readonly actual: number;
  readonly normal: number;
}

export interface Clip {
  readonly laneCount: number;
  readonly length: Rational;
  readonly events: readonly ClipEvent[];
  readonly tuplets: readonly ClipTuplet[];
  readonly ties: readonly TieEdge[];
  readonly slurs: readonly SlurSpan[];
  readonly lyrics: readonly Lyric[];
  /** 範囲外へのタイ・スラーを切った数（警告用）。 */
  readonly cut: number;
  /** 枠の一部しか範囲に入らずコピーしなかった連符の音の数。 */
  readonly droppedTupletNotes: number;
}

export function copyRange(p: Project, r: Range): Clip {
  const laneOrder = p.lanes.map((l) => l.id);
  const top = Math.min(...r.laneIds.map((l) => laneOrder.indexOf(l)));
  // 連符は、枠全体が範囲に入るときだけコピー（一部だけの連符の音はコピーしない）
  const tuplets = p.tuplets.filter((t) => r.laneIds.includes(t.laneId) && le(r.start, t.onset) && le(tupletEnd(t), r.end));
  const tupletSet = new Set(tuplets.map((t) => t.id));
  const all = eventsInRange(p, r);
  const evs = all.filter((e) => !e.tupletIds?.length || tupletSet.has(e.tupletIds[0]!));
  const droppedTupletNotes = all.length - evs.length;
  const ids = new Set(evs.map((e) => e.id));
  const ties = p.ties.filter((t) => ids.has(t.from) && ids.has(t.to));
  const slurs = p.slurs.filter((s) => ids.has(s.start) && ids.has(s.end));
  const cut =
    p.ties.filter((t) => ids.has(t.from) !== ids.has(t.to)).length + p.slurs.filter((s) => ids.has(s.start) !== ids.has(s.end)).length;
  return {
    laneCount: r.laneIds.length,
    length: sub(r.end, r.start),
    events: evs.map((e) => ({
      oldId: e.id,
      laneOffset: laneOrder.indexOf(e.laneId) - top,
      onset: sub(e.onset, r.start),
      duration: e.duration,
      kind: e.kind,
      ...(e.kind === 'note'
        ? { pitch: e.pitch, ...(e.chordGroupId ? { chordGroupId: e.chordGroupId } : {}), ...(e.marks ? { marks: e.marks } : {}) }
        : {}),
      ...(e.tupletIds?.[0] ? { tupletId: e.tupletIds[0] } : {}),
    })),
    tuplets: tuplets.map((t) => ({
      oldId: t.id,
      laneOffset: laneOrder.indexOf(t.laneId) - top,
      onset: sub(t.onset, r.start),
      duration: t.duration,
      actual: t.actual,
      normal: t.normal,
    })),
    droppedTupletNotes,
    ties,
    slurs,
    lyrics: p.lyrics.filter((l) => ids.has(l.noteId)).map((l) => ({ ...l, ...(l.extendTo ? { extendTo: l.extendTo.filter((x) => ids.has(x)) } : {}) })),
    cut,
  };
}

/** 貼付：クリップの左上を (laneId, time) に置く。新しい ID を発行し、関係を再マップ。 */
export function pasteClip(p: Project, clip: Clip, laneId: Id, time: Rational, opts: PlaceOptions = {}): CommandResult<{ ids: Id[] }> {
  if (clip.events.length === 0 && clip.tuplets.length === 0) return fail('clip.empty', 'クリップボードが空です');
  const idMap = new Map<Id, Id>();
  const groupMap = new Map<Id, Id>();
  const tupletMap = new Map<Id, Id>();
  const newTuplets: TupletGroup[] = [];
  for (const t of clip.tuplets) {
    const lane = laneShift(p, laneId, t.laneOffset);
    if (!lane) return fail('range.lane', '貼付先のレーンが足りません');
    const id = newId('tp');
    tupletMap.set(t.oldId, id);
    newTuplets.push({ id, laneId: lane, onset: add(time, t.onset), duration: t.duration, actual: t.actual, normal: t.normal });
  }
  const placed: MusicEvent[] = [];
  for (const c of clip.events) {
    const lane = laneShift(p, laneId, c.laneOffset);
    if (!lane) return fail('range.lane', '貼付先のレーンが足りません');
    const id = newId(c.kind === 'note' ? 'n' : 'r');
    idMap.set(c.oldId, id);
    const onset = add(time, c.onset);
    const tp = c.tupletId && tupletMap.get(c.tupletId) ? { tupletIds: [tupletMap.get(c.tupletId)!] } : {};
    if (c.kind === 'note') {
      let g: Id | undefined;
      if (c.chordGroupId) {
        g = groupMap.get(c.chordGroupId) ?? newId('ch');
        groupMap.set(c.chordGroupId, g);
      }
      placed.push({
        id,
        laneId: lane,
        onset,
        duration: c.duration,
        kind: 'note',
        pitch: c.pitch!,
        ...(g ? { chordGroupId: g } : {}),
        ...(c.marks ? { marks: c.marks } : {}),
        ...tp,
      });
    } else placed.push({ id, laneId: lane, onset, duration: c.duration, kind: 'rest', ...tp });
  }
  // 連符の枠と重なる既存の音も衝突として扱う
  const tupletHits = newTuplets.flatMap((t) => eventsOverlapping(p, t.laneId, t.onset, tupletEnd(t)));
  if (tupletHits.length > 0 && !opts.replace) return fail('collision', `貼付先に既存の音が${tupletHits.length}個あります`, true);
  const base0 = tupletHits.length > 0 ? removeIds(p, new Set(tupletHits.map((e) => e.id))) : p;
  const r = place(base0, placed, new Set(), opts);
  if (!r.ok) return r;
  // 置換で中身が空になり、貼付した音と重なる既存の連符の枠は外す
  const isEmptyHitTuplet = (t: TupletGroup) =>
    !!opts.replace &&
    tupletMembers(r.project, t).length === 0 &&
    placed.some((e) => e.laneId === t.laneId && lt(e.onset, tupletEnd(t)) && lt(t.onset, add(e.onset, e.duration)));
  const m = (id: Id) => idMap.get(id)!;
  let proj: Project = {
    ...r.project,
    tuplets: [...r.project.tuplets.filter((t) => !isEmptyHitTuplet(t)), ...newTuplets],
    ties: [...r.project.ties, ...clip.ties.map((t) => ({ ...t, from: m(t.from), to: m(t.to) }))],
    slurs: [...r.project.slurs, ...clip.slurs.map((s) => ({ ...s, id: newId('sl'), start: m(s.start), end: m(s.end) }))],
    lyrics: [
      ...r.project.lyrics,
      ...clip.lyrics.map((l) => ({ ...l, noteId: m(l.noteId), ...(l.extendTo ? { extendTo: l.extendTo.map(m) } : {}) })),
    ],
  };
  // 歌詞を持たないレーン（ピアノ）に貼った歌詞は外す
  const lyricLanes = new Set(proj.lanes.filter((l) => l.lyrics).map((l) => l.id));
  proj = { ...proj, lyrics: proj.lyrics.filter((l) => lyricLanes.has(proj.events[l.noteId]?.laneId ?? '')) };
  const tp = tupletProblems(proj);
  if (tp.length > 0) return fail(tp[0]!.code, `貼り付けできません：${tp[0]!.message}`);
  const notes = [
    ...(r.replaced + tupletHits.length > 0 ? [`${r.replaced + tupletHits.length}個の音を置き換えました`] : []),
    ...(clip.cut > 0 ? [`範囲外とのタイ・スラー${clip.cut}個はコピーしていません`] : []),
    ...(clip.droppedTupletNotes > 0 ? [`一部だけ範囲に入った連符の音${clip.droppedTupletNotes}個はコピーしていません`] : []),
  ];
  return { ok: true, project: proj, ids: [...idMap.values()], ...(notes.length ? { notes } : {}) };
}

/** 範囲内のイベントを削除（時間は詰めない）。 */
export function deleteRange(p: Project, r: Range): CommandResult {
  const ids = new Set(eventsInRange(p, r).map((e) => e.id));
  const tuplets = p.tuplets.filter((t) => r.laneIds.includes(t.laneId) && le(r.start, t.onset) && le(tupletEnd(t), r.end));
  if (ids.size === 0 && tuplets.length === 0) return fail('missing', '範囲内に音がありません');
  const drop = new Set(tuplets.map((t) => t.id));
  const removed = removeIds(p, ids);
  // 枠ごと範囲に入った連符は枠も消す
  return { ok: true, project: { ...removed, tuplets: removed.tuplets.filter((t) => !drop.has(t.id)) } };
}
