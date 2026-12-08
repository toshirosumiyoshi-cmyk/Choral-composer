/**
 * 基本編集コマンド。すべて純粋関数：Project を受け取り、新しい Project か失敗を返す。
 * 原則：固定時間（削除で後続を詰めない）、既存音を無断で短縮・削除しない。
 */
import { computeMeasures, totalLength } from '../domain/measures';
import { eventEnd, eventsOverlapping, laneEvents, newId } from '../domain/project';
import { add, eq, gt, isPositive, le, lt, sub, ZERO, type Rational } from '../domain/rational';
import { pitchEquals, transposeOctave, withAlter, type Alter, type Pitch } from '../domain/pitch';
import type { Id, KeySignature, MeasureDef, Meter, MusicEvent, NoteEvent, Project, RestEvent } from '../domain/types';
import { isNotatable } from '../domain/durations';
import { toWrittenLength, tupletEnd, tupletProblems, tupletsOverlapping } from '../domain/tuplets';
import { fail, type CommandResult } from './result';

const TUPLET_LOCKED = '連符の中の音は分割・結合・伸縮できません（連符を解除してから操作してください）';

/** 連符に属する音か。 */
export function inTuplet(e: MusicEvent | undefined): boolean {
  return !!e?.tupletIds?.length;
}

// ---------------------------------------------------------------- helpers

function withEvents(p: Project, events: Record<Id, MusicEvent>): Project {
  return { ...p, events };
}

/** 曲末が end に届くまで、最後の小節と同じ拍子の小節を追加する。 */
export function ensureLength(p: Project, end: Rational): Project {
  let measures = computeMeasures(p);
  if (le(end, totalLength(measures))) return p;
  const defs: MeasureDef[] = [...p.measures];
  let guard = 0;
  while (gt(end, totalLength(measures))) {
    if (guard++ > 10000) throw new Error('小節の追加が上限を超えました');
    defs.push({});
    measures = computeMeasures({ measures: defs });
  }
  return { ...p, measures: defs };
}

/** イベントの削除と、それを参照する関係データの掃除。 */
function removeEventsRaw(p: Project, ids: ReadonlySet<Id>): Project {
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

function getNote(p: Project, id: Id): NoteEvent | undefined {
  const e = p.events[id];
  return e && e.kind === 'note' ? e : undefined;
}

// ---------------------------------------------------------------- insert

export interface InsertSpec {
  laneId: Id;
  onset: Rational;
  duration: Rational;
  /** 省略時は休符。 */
  pitch?: Pitch;
  id?: Id;
  /** ピアノ重音：同じグループ・同時刻・同音価の音符とは重なってよい。 */
  chordGroupId?: Id;
}

/** 空欄にイベントを置く。既存イベントと重なる場合は失敗（無断で上書きしない）。曲末を越えれば小節を追加。 */
export function insertEvent(p: Project, spec: InsertSpec): CommandResult<{ id: Id }> {
  if (!p.lanes.some((l) => l.id === spec.laneId)) return fail('lane', `レーンがありません: ${spec.laneId}`);
  if (lt(spec.onset, ZERO)) return fail('onset', '開始位置が負です');
  if (!isPositive(spec.duration)) return fail('duration', '長さが0以下です');
  const end = add(spec.onset, spec.duration);
  const hit = eventsOverlapping(p, spec.laneId, spec.onset, end).filter(
    (e) =>
      !(
        spec.pitch &&
        spec.chordGroupId &&
        e.kind === 'note' &&
        e.chordGroupId === spec.chordGroupId &&
        eq(e.onset, spec.onset) &&
        eq(e.duration, spec.duration)
      ),
  );
  if (hit.length > 0) return fail('occupied', '置く場所に既存の音・休符があります');
  // 連符の区間：完全に内側なら連符の音として置く。はみ出しは拒否
  const tps = tupletsOverlapping(p, spec.laneId, spec.onset, end);
  const tp = tps[0];
  if (tps.length > 1 || (tp && (lt(spec.onset, tp.onset) || gt(end, tupletEnd(tp)))))
    return fail('tuplet.outside', '連符の区間をまたいで音は置けません');
  if (tp && !isNotatable(toWrittenLength(tp, spec.duration))) return fail('tuplet.notatable', '連符の中で記譜できない長さです');
  const id = spec.id ?? newId(spec.pitch ? 'n' : 'r');
  if (p.events[id]) return fail('id', `IDが重複しています: ${id}`);
  const tupletIds = tp ? { tupletIds: [tp.id] } : {};
  const ev: MusicEvent = spec.pitch
    ? {
        id,
        laneId: spec.laneId,
        onset: spec.onset,
        duration: spec.duration,
        kind: 'note',
        pitch: spec.pitch,
        ...(spec.chordGroupId ? { chordGroupId: spec.chordGroupId } : {}),
        ...tupletIds,
      }
    : { id, laneId: spec.laneId, onset: spec.onset, duration: spec.duration, kind: 'rest', ...tupletIds };
  const grown = ensureLength(p, end);
  return { ok: true, project: withEvents(grown, { ...grown.events, [id]: ev }), id };
}

// ---------------------------------------------------------------- pitch edits

export interface PitchEditOptions {
  /** 音高変更で成り立たなくなるタイを解除してよいか（false なら確認を求める失敗を返す）。 */
  breakTies?: boolean;
}

function applyPitch(p: Project, updates: ReadonlyMap<Id, Pitch>, opts: PitchEditOptions): CommandResult {
  const events: Record<Id, MusicEvent> = { ...p.events };
  for (const [id, pitch] of updates) {
    const e = events[id];
    if (!e) return fail('missing', `イベントがありません: ${id}`);
    const { measureRest: _drop, ...rest } = e as RestEvent;
    void _drop;
    const note: NoteEvent = { ...(rest as Omit<RestEvent, 'kind'>), kind: 'note', pitch };
    events[id] = note;
  }
  const broken = p.ties.filter((t) => {
    const a = events[t.from];
    const b = events[t.to];
    return (updates.has(t.from) || updates.has(t.to)) && !(a?.kind === 'note' && b?.kind === 'note' && pitchEquals(a.pitch, b.pitch));
  });
  if (broken.length > 0 && !opts.breakTies)
    return fail('tie.conflict', '音高の変更でタイが成り立たなくなります。タイを解除しますか？', true);
  const brokenSet = new Set(broken);
  return {
    ok: true,
    project: { ...p, events, ties: p.ties.filter((t) => !brokenSet.has(t)) },
    ...(broken.length > 0 ? { notes: [`タイを${broken.length}個解除しました`] } : {}),
  };
}

/** 音高だけを上書き（音価・開始位置・歌詞は保持）。休符を選んでいれば同じ時間の音符に変える。 */
export function replacePitch(p: Project, id: Id, pitch: Pitch, opts: PitchEditOptions = {}): CommandResult {
  return applyPitch(p, new Map([[id, pitch]]), opts);
}

/** alter を絶対値で設定（累積加算ではない）。 */
export function setAlter(p: Project, ids: readonly Id[], alter: Alter, opts: PitchEditOptions = {}): CommandResult {
  const m = new Map<Id, Pitch>();
  for (const id of ids) {
    const n = getNote(p, id);
    if (n) m.set(id, withAlter(n.pitch, alter));
  }
  if (m.size === 0) return fail('no-note', '臨時記号を付ける音がありません');
  return applyPitch(p, m, opts);
}

/** ±オクターブ（音名・alter はそのまま）。タイは両端が同時に動けば保たれる。 */
export function shiftOctave(p: Project, ids: readonly Id[], delta: number, opts: PitchEditOptions = {}): CommandResult {
  const m = new Map<Id, Pitch>();
  for (const id of ids) {
    const n = getNote(p, id);
    if (!n) continue;
    const oct = n.pitch.octave + delta;
    if (oct < 0 || oct > 8) return fail('range', 'これ以上オクターブを動かせません');
    m.set(id, transposeOctave(n.pitch, delta));
  }
  if (m.size === 0) return fail('no-note', 'オクターブを変える音がありません');
  return applyPitch(p, m, opts);
}

// ---------------------------------------------------------------- delete / rest

/** 削除。後続は詰めない。空いた所は未入力（休符にしない）。 */
export function deleteEvents(p: Project, ids: readonly Id[]): CommandResult {
  const set = new Set(ids.filter((id) => p.events[id]));
  if (set.size === 0) return fail('missing', '削除する対象がありません');
  return { ok: true, project: removeEventsRaw(p, set) };
}

/** 音符を同じ時間の休符に変える（歌詞・タイ・スラーは外れる）。 */
export function toRest(p: Project, ids: readonly Id[]): CommandResult {
  const notes = ids.map((id) => p.events[id]).filter((e): e is MusicEvent => !!e);
  if (notes.length === 0) return fail('missing', '対象がありません');
  const cleaned = removeEventsRaw(p, new Set(notes.filter((e) => e.kind === 'note').map((e) => e.id)));
  const events = { ...cleaned.events };
  for (const e of notes) {
    events[e.id] = {
      id: e.id,
      laneId: e.laneId,
      onset: e.onset,
      duration: e.duration,
      kind: 'rest',
      ...(e.tupletIds ? { tupletIds: e.tupletIds } : {}),
    };
  }
  return { ok: true, project: withEvents(cleaned, events) };
}

/** レーンの [start,end) にある空欄だけを休符で埋める。 */
export function fillRests(p: Project, laneId: Id, start: Rational, end: Rational): CommandResult<{ ids: Id[] }> {
  const evs = eventsOverlapping(p, laneId, start, end);
  const ids: Id[] = [];
  let cursor = start;
  let proj = p;
  const gaps: [Rational, Rational][] = [];
  for (const e of evs) {
    if (lt(cursor, e.onset)) gaps.push([cursor, e.onset]);
    if (gt(eventEnd(e), cursor)) cursor = eventEnd(e);
  }
  if (lt(cursor, end)) gaps.push([cursor, end]);
  for (const [a, b] of gaps) {
    const r = insertEvent(proj, { laneId, onset: a, duration: sub(b, a) });
    if (!r.ok) return r;
    proj = r.project;
    ids.push(r.id);
  }
  if (ids.length === 0) return fail('no-gap', '空欄がありません');
  return { ok: true, project: proj, ids };
}

// ---------------------------------------------------------------- split / merge / tie

/** 1つの音を時刻 at で2つの独立した発音に分ける。全体の長さは不変。歌詞は最初の音に残す。 */
export function splitEvent(p: Project, id: Id, at: Rational): CommandResult<{ firstId: Id; secondId: Id }> {
  const e = p.events[id];
  if (!e) return fail('missing', `イベントがありません: ${id}`);
  if (!(gt(at, e.onset) && lt(at, eventEnd(e)))) return fail('split.edge', '端点では分割できません');
  if (inTuplet(e)) return fail('tuplet.locked', TUPLET_LOCKED);
  if (e.kind === 'note' && e.chordGroupId) return fail('split.chord', '重音の分割は未対応です（Phase 4）');
  const secondId = newId(e.kind === 'note' ? 'n' : 'r');
  const { written: _w, ...base } = e;
  void _w;
  const first: MusicEvent = { ...base, duration: sub(at, e.onset) } as MusicEvent;
  const second: MusicEvent = { ...base, id: secondId, onset: at, duration: sub(eventEnd(e), at) } as MusicEvent;
  return {
    ok: true,
    project: {
      ...p,
      events: { ...p.events, [id]: first, [secondId]: second },
      // 外側へ出ていくタイ・スラー終端は後半へ移す
      ties: p.ties.map((t) => (t.from === id ? { ...t, from: secondId } : t)),
      slurs: p.slurs.map((s) => (s.end === id && s.start !== id ? { ...s, end: secondId } : s)),
    },
    firstId: id,
    secondId,
  };
}

export interface MergeOptions {
  /** 後ろの音の歌詞を捨ててよいか。 */
  dropSecondLyrics?: boolean;
}

/** 同じレーンで隣接する同音（同じ綴り）または休符同士を1つの論理音にする。 */
export function mergeEvents(p: Project, firstId: Id, secondId: Id, opts: MergeOptions = {}): CommandResult {
  const a = p.events[firstId];
  const b = p.events[secondId];
  if (!a || !b) return fail('missing', '結合する対象がありません');
  if (a.laneId !== b.laneId) return fail('merge.lane', '同じレーンの音に限ります');
  if (inTuplet(a) || inTuplet(b)) return fail('tuplet.locked', TUPLET_LOCKED);
  if (!eq(eventEnd(a), b.onset)) return fail('merge.adjacent', '時間的に隣接した音に限ります');
  if (a.kind !== b.kind) return fail('merge.kind', '音符と休符は結合できません');
  if (a.kind === 'note' && b.kind === 'note' && !pitchEquals(a.pitch, b.pitch))
    return fail('merge.pitch', '同じ綴りの同音に限ります（異名同音は不可）');
  if ((a.kind === 'note' && a.chordGroupId) || (b.kind === 'note' && b.chordGroupId))
    return fail('merge.chord', '重音の結合は未対応です（Phase 4）');
  const secondLyrics = p.lyrics.filter((l) => l.noteId === secondId);
  if (secondLyrics.length > 0 && !opts.dropSecondLyrics)
    return fail('merge.lyrics', '後ろの音に歌詞があります。削除して結合しますか？', true);

  const { written: _w, ...base } = a;
  void _w;
  const merged = { ...base, duration: add(a.duration, b.duration) } as MusicEvent;
  const events = { ...p.events, [firstId]: merged };
  delete events[secondId];
  const ties = p.ties
    .filter((t) => !(t.from === firstId && t.to === secondId))
    .map((t) => (t.from === secondId ? { ...t, from: firstId } : t.to === secondId ? { ...t, to: firstId } : t));
  const slurs = p.slurs
    .map((s) => ({ ...s, start: s.start === secondId ? firstId : s.start, end: s.end === secondId ? firstId : s.end }))
    .filter((s) => s.start !== s.end);
  const lyrics = p.lyrics
    .filter((l) => l.noteId !== secondId)
    .map((l) => (l.extendTo?.includes(secondId) ? { ...l, extendTo: l.extendTo.filter((x) => x !== secondId) } : l));
  return { ok: true, project: { ...p, events, ties, slurs, lyrics } };
}

/** タイを付ける：記譜境界を残したまま発音を持続。 */
export function addTie(p: Project, fromId: Id, toId: Id): CommandResult {
  const a = getNote(p, fromId);
  const b = getNote(p, toId);
  if (!a || !b) return fail('tie.kind', 'タイは音符同士に限ります');
  if (a.laneId !== b.laneId) return fail('tie.lane', '同じレーンの音に限ります');
  if (!eq(eventEnd(a), b.onset)) return fail('tie.adjacent', '時間的に隣接した音に限ります');
  if (!pitchEquals(a.pitch, b.pitch)) return fail('tie.pitch', '同じ綴りの同音に限ります');
  if (p.ties.some((t) => t.from === fromId && t.to === toId)) return fail('tie.exists', 'すでにタイがあります');
  if (p.lyrics.some((l) => l.noteId === toId))
    return fail('tie.lyrics', 'タイの継続音に歌詞があります。先に歌詞を外してください');
  return { ok: true, project: { ...p, ties: [...p.ties, { from: fromId, to: toId }] } };
}

export function removeTie(p: Project, fromId: Id, toId: Id): CommandResult {
  if (!p.ties.some((t) => t.from === fromId && t.to === toId)) return fail('tie.missing', 'タイがありません');
  return { ok: true, project: { ...p, ties: p.ties.filter((t) => !(t.from === fromId && t.to === toId)) } };
}

// ---------------------------------------------------------------- resize

/** 長さの変更。短縮した分は空欄。延長は空いている範囲に限る（衝突は拒否）。 */
export function resizeEvent(p: Project, id: Id, duration: Rational): CommandResult {
  const e = p.events[id];
  if (!e) return fail('missing', `イベントがありません: ${id}`);
  if (!isPositive(duration)) return fail('duration', '長さが0以下です');
  if (eq(duration, e.duration)) return { ok: true, project: p };
  if (inTuplet(e)) return fail('tuplet.locked', TUPLET_LOCKED);
  if (tupletsOverlapping(p, e.laneId, e.onset, add(e.onset, duration)).length > 0)
    return fail('tuplet.collision', '連符の区間には伸ばせません');
  const end = add(e.onset, duration);
  if (gt(duration, e.duration)) {
    const hit = eventsOverlapping(p, e.laneId, eventEnd(e), end, new Set([id]));
    if (hit.length > 0) return fail('collision', '延長先に他の音があります');
  }
  const { written: _w, ...base } = e;
  void _w;
  const grown = ensureLength(p, end);
  const removedTies = grown.ties.filter((t) => t.from === id);
  return {
    ok: true,
    project: {
      ...grown,
      events: { ...grown.events, [id]: { ...base, duration } as MusicEvent },
      ties: grown.ties.filter((t) => t.from !== id),
    },
    ...(removedTies.length > 0 ? { notes: ['長さの変更でタイを解除しました'] } : {}),
  };
}

// ---------------------------------------------------------------- measures

/** 第 n 小節（1始まり）から調号を変える。入力済みの実音は変えない。 */
export function setKeyFrom(p: Project, measureNumber: number, key: KeySignature): CommandResult {
  const i = measureNumber - 1;
  if (i < 0 || i >= p.measures.length) return fail('measure', '小節がありません');
  const ms = computeMeasures(p);
  const prev = i > 0 ? ms[i - 1]!.key : undefined;
  const defs = [...p.measures];
  const same = prev && prev.fifths === key.fifths && prev.mode === key.mode;
  const { key: _k, ...rest } = defs[i]!;
  void _k;
  defs[i] = same ? rest : { ...rest, key };
  // 次の小節が明示的に同じ調なら冗長なので外す
  const next = defs[i + 1];
  if (next?.key && next.key.fifths === key.fifths && next.key.mode === key.mode) {
    const { key: _n, ...nrest } = next;
    void _n;
    defs[i + 1] = nrest;
  }
  return { ok: true, project: { ...p, measures: defs } };
}

function sameMeter(a: Meter | undefined, b: Meter | undefined): boolean {
  return !!a && !!b && a.beats === b.beats && a.beatType === b.beatType;
}

export interface MeterOptions {
  /** 小節線をまたぐ音が生じても変更する（タイで書かれる）。 */
  force?: boolean;
}

/**
 * 第 n 小節から拍子を変える（小節境界のみ）。音は絶対時刻を保ち、削除しない。
 * 新たに小節線をまたぐ音があれば確認を求める。連符が小節線をまたぐ場合は拒否。
 */
export function setMeterFrom(p: Project, measureNumber: number, meter: Meter, opts: MeterOptions = {}): CommandResult<{ crossing: number }> {
  const i = measureNumber - 1;
  if (i < 0 || i >= p.measures.length) return fail('measure', '小節がありません');
  if (!Number.isInteger(meter.beats) || meter.beats < 1 || meter.beats > 32) return fail('meter', '拍子の分子は 1〜32 で指定してください');
  if (i === 0 && p.measures[0]!.length) return fail('meter.pickup', '弱起の小節の拍子は変えられません（第2小節以降で変更してください）');
  const before = computeMeasures(p);
  const prev = i > 0 ? before[i - 1]!.meter : undefined;
  const defs = [...p.measures];
  const { meter: _m, ...rest } = defs[i]!;
  void _m;
  defs[i] = sameMeter(prev, meter) ? rest : { ...rest, meter };
  const next = defs[i + 1];
  if (next?.meter && sameMeter(next.meter, meter)) {
    const { meter: _n, ...nrest } = next;
    void _n;
    defs[i + 1] = nrest;
  }
  let proj: Project = { ...p, measures: defs };
  // 音が曲末からはみ出さないよう小節を足す
  const lastEnd = Object.values(p.events).reduce<Rational>((m, e) => (gt(eventEnd(e), m) ? eventEnd(e) : m), ZERO);
  proj = ensureLength(proj, lastEnd);
  const after = computeMeasures(proj);
  const crosses = (ms: typeof after, e: MusicEvent) => ms.some((m) => gt(m.start, e.onset) && lt(m.start, eventEnd(e)));
  const crossing = Object.values(p.events).filter((e) => crosses(after, e) && !crosses(before, e)).length;
  const tps = tupletProblems(proj).filter((x) => x.code === 'tuplet.barline');
  if (tps.length > 0) return fail('meter.tuplet', '拍子を変えると連符が小節線をまたぎます。先に連符を解除してください');
  if (crossing > 0 && !opts.force)
    return fail('meter.crossing', `${crossing}個の音が新しい小節線をまたぎます（消さずにタイで書かれます）。変更しますか？`, true);
  return { ok: true, project: proj, crossing, ...(crossing > 0 ? { notes: [`${crossing}個の音が小節線をまたぎます（タイで出力）`] } : {}) };
}

// ---------------------------------------------------------------- slurs

/** スラー：開始音〜終了音（同じレーン、異なる音高も可）。 */
export function addSlur(p: Project, startId: Id, endId: Id): CommandResult<{ id: Id }> {
  const a = getNote(p, startId);
  const b = getNote(p, endId);
  if (!a || !b) return fail('slur.kind', 'スラーの端は音符にしてください');
  if (a.laneId !== b.laneId) return fail('slur.lane', '同じ声部の音を選んでください');
  if (!lt(a.onset, b.onset)) return fail('slur.order', 'スラーには2つ以上の音が必要です');
  const overlapping = p.slurs.filter((s) => {
    const x = p.events[s.start];
    const y = p.events[s.end];
    return x && y && x.laneId === a.laneId && lt(x.onset, eventEnd(b)) && lt(a.onset, eventEnd(y));
  });
  if (overlapping.length > 0) return fail('slur.overlap', 'その範囲にはすでにスラーがあります');
  const id = newId('sl');
  return { ok: true, project: { ...p, slurs: [...p.slurs, { id, start: startId, end: endId }] }, id };
}

/** 指定した音に関わる（またはその範囲に含む）スラーを外す。 */
export function removeSlursTouching(p: Project, ids: readonly Id[]): CommandResult {
  const evs = ids.map((id) => p.events[id]).filter((e): e is MusicEvent => !!e);
  const hit = p.slurs.filter((s) => {
    const x = p.events[s.start];
    const y = p.events[s.end];
    return x && y && evs.some((e) => e.laneId === x.laneId && !lt(e.onset, x.onset) && !gt(e.onset, y.onset));
  });
  if (hit.length === 0) return fail('slur.missing', 'スラーがありません');
  const drop = new Set(hit);
  return { ok: true, project: { ...p, slurs: p.slurs.filter((s) => !drop.has(s)) }, notes: [`スラーを${hit.length}個外しました`] };
}

/** 初期テンポ（四分音符BPM）。 */
export function setTempo(p: Project, bpm: number): CommandResult {
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 400) return fail('tempo', 'テンポは 20〜400 の範囲で指定してください');
  return { ok: true, project: { ...p, tempo: Math.round(bpm) } };
}

// ---------------------------------------------------------------- queries used by editor

/** 時刻 t にあるイベント（開始 ≤ t < 終了）。 */
export function eventAt(p: Project, laneId: Id, t: Rational): MusicEvent | undefined {
  return laneEvents(p, laneId).find((e) => le(e.onset, t) && lt(t, eventEnd(e)));
}
