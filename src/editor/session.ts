/**
 * 入力コントローラ（DOM 非依存）。UI・物理キーボードはここを呼ぶだけ。
 * 状態遷移は docs/state-transitions.md を参照。
 */
import { commit, createHistory, redo as historyRedo, undo as historyUndo, type History } from '../commands/history';
import {
  deleteEvents,
  eventAt,
  fillRests,
  insertEvent,
  replacePitch,
  setAlter,
  shiftOctave,
  splitEvent,
  mergeEvents,
  addTie,
  toRest,
} from '../commands/edit';
import type { CommandResult } from '../commands/result';
import { writtenToRational } from '../domain/durations';
import { computeMeasures, totalLength } from '../domain/measures';
import { eventEnd, getLane, laneEvents } from '../domain/project';
import { add, floorTo, gt, le, lt, max, mul, rat, sub, ZERO, type Rational } from '../domain/rational';
import { nearestPitch, type Alter, type Pitch, type Step } from '../domain/pitch';
import type { Id, NoteEvent, Project, WrittenDuration } from '../domain/types';

export type InputMode = 'melody' | 'satb';

export interface Cursor {
  readonly laneId: Id;
  readonly time: Rational;
}

export interface EditorState {
  readonly mode: InputMode;
  /** 音名ボタン1回で置く新規音符の長さ。 */
  readonly inputDuration: WrittenDuration;
  /** ドラッグ・切断・カーソル移動の吸着単位（四分音符=1）。 */
  readonly grid: Rational;
  /** 空欄へ新規配置する位置。選択中は null。 */
  readonly cursor: Cursor | null;
  /** 既存音符の明示選択。 */
  readonly selection: readonly Id[];
  /** 直前に入力した音（臨時記号・オクターブ補正の対象）。 */
  readonly lastInputId: Id | null;
  /** 鍵盤の対象レーン。 */
  readonly targetLaneId: Id;
  /** 四声入力の順序。 */
  readonly satbOrder: readonly Id[];
  /** 単音入力時の試聴。 */
  readonly audition: boolean;
}

export interface Session {
  readonly history: History;
  readonly editor: EditorState;
}

export interface ActionResult {
  readonly session: Session;
  /** 状態表示に出す短いメッセージ。 */
  readonly message?: string;
  /** 確認が必要な場合の質問。UI は確認後 force=true で同じ操作を再実行する。 */
  readonly confirm?: string;
  /** 試聴する音。 */
  readonly sound?: readonly Pitch[];
}

export function createSession(project: Project): Session {
  const first = project.lanes[0]?.id ?? 'S';
  return {
    history: createHistory(project),
    editor: {
      mode: 'melody',
      inputDuration: { denominator: 4, dots: 0 },
      grid: rat(1, 4),
      cursor: { laneId: first, time: ZERO },
      selection: [],
      lastInputId: null,
      targetLaneId: first,
      satbOrder: project.lanes.filter((l) => ['S', 'A', 'T', 'B'].includes(l.id)).map((l) => l.id),
      audition: true,
    },
  };
}

const project = (s: Session) => s.history.present;

function withEditor(s: Session, patch: Partial<EditorState>): Session {
  return { ...s, editor: { ...s.editor, ...patch } };
}

function applyCommand(s: Session, r: CommandResult, editorPatch: Partial<EditorState> = {}): ActionResult {
  if (!r.ok) {
    return r.error.needsConfirmation ? { session: s, confirm: r.error.message } : { session: s, message: r.error.message };
  }
  const next: Session = { history: commit(s.history, r.project), editor: { ...s.editor, ...editorPatch } };
  return { session: next, ...(r.notes?.length ? { message: r.notes.join(' / ') } : {}) };
}

/** 編集対象：明示選択 > 直前入力音。 */
export function pitchTargets(s: Session): Id[] {
  const p = project(s);
  if (s.editor.selection.length > 0) return s.editor.selection.filter((id) => p.events[id]);
  if (s.editor.lastInputId && p.events[s.editor.lastInputId]) return [s.editor.lastInputId];
  return [];
}

/** 四声入力：次の声部（最後なら時間を進めて先頭へ）。 */
function advanceCursor(s: Session, cursor: Cursor, duration: Rational): Cursor {
  if (s.editor.mode === 'satb') {
    const order = s.editor.satbOrder;
    const i = order.indexOf(cursor.laneId);
    if (i >= 0 && i < order.length - 1) return { laneId: order[i + 1]!, time: cursor.time };
    return { laneId: order[0] ?? cursor.laneId, time: add(cursor.time, duration) };
  }
  return { laneId: cursor.laneId, time: add(cursor.time, duration) };
}

// ---------------------------------------------------------------- pitch input

/** 鍵盤の音名ボタン：選択中なら音高だけ上書き、そうでなければカーソル位置に新規配置して前進。 */
export function inputPitch(s: Session, pitch: Pitch, force = false): ActionResult {
  const p = project(s);
  const sel = s.editor.selection;
  if (sel.length === 1) {
    const r = applyCommand(s, replacePitch(p, sel[0]!, pitch, { breakTies: force }));
    return r.confirm || r.message ? r : { ...r, sound: [pitch] };
  }
  if (sel.length > 1) return { session: s, message: '複数選択中は音名で上書きできません' };
  const cursor = s.editor.cursor;
  if (!cursor) return { session: s, message: '入力位置をタップしてください' };
  const duration = writtenToRational(s.editor.inputDuration);
  const r = insertEvent(p, { laneId: cursor.laneId, onset: cursor.time, duration, pitch });
  if (!r.ok) return { session: s, message: r.error.code === 'occupied' ? '空きが足りません（既存の音を上書きしません）' : r.error.message };
  const nextCursor = advanceCursor(s, cursor, duration);
  return {
    ...applyCommand(s, r, { cursor: nextCursor, lastInputId: r.id, targetLaneId: nextCursor.laneId }),
    sound: [pitch],
  };
}

/** 物理キーボード：直前の確定音（休符は参照しない）に最も近い音高を選ぶ。 */
export function referencePitchFor(p: Project, laneId: Id, before: Rational): Pitch {
  const prev = laneEvents(p, laneId)
    .filter((e): e is NoteEvent => e.kind === 'note' && le(eventEnd(e), before))
    .pop();
  return prev ? prev.pitch : getLane(p, laneId).referencePitch;
}

export function inputPitchClass(s: Session, step: Step, alter: Alter, force = false): ActionResult {
  const p = project(s);
  const selId = s.editor.selection[0];
  const sel = selId ? p.events[selId] : undefined;
  const laneId = sel?.laneId ?? s.editor.cursor?.laneId ?? s.editor.targetLaneId;
  const time = sel?.onset ?? s.editor.cursor?.time ?? ZERO;
  return inputPitch(s, nearestPitch(step, alter, referencePitchFor(p, laneId, time)), force);
}

export function inputRest(s: Session): ActionResult {
  const p = project(s);
  if (s.editor.selection.length > 0) return applyCommand(s, toRest(p, s.editor.selection));
  const cursor = s.editor.cursor;
  if (!cursor) return { session: s, message: '入力位置をタップしてください' };
  const duration = writtenToRational(s.editor.inputDuration);
  const r = insertEvent(p, { laneId: cursor.laneId, onset: cursor.time, duration });
  if (!r.ok) return { session: s, message: r.error.code === 'occupied' ? '空きが足りません' : r.error.message };
  const nextCursor = advanceCursor(s, cursor, duration);
  return applyCommand(s, r, { cursor: nextCursor, lastInputId: null, targetLaneId: nextCursor.laneId });
}

export function applyAlter(s: Session, alter: Alter, force = false): ActionResult {
  const ids = pitchTargets(s);
  if (ids.length === 0) return { session: s, message: '臨時記号を付ける音がありません' };
  const r = applyCommand(s, setAlter(project(s), ids, alter, { breakTies: force }));
  return withSound(r, ids);
}

export function applyOctave(s: Session, delta: number, force = false): ActionResult {
  const ids = pitchTargets(s);
  if (ids.length === 0) return { session: s, message: 'オクターブを変える音がありません' };
  const r = applyCommand(s, shiftOctave(project(s), ids, delta, { breakTies: force }));
  return withSound(r, ids);
}

function withSound(r: ActionResult, ids: readonly Id[]): ActionResult {
  if (r.confirm || r.message) return r;
  const p = r.session.history.present;
  const sound = ids.map((id) => p.events[id]).flatMap((e) => (e?.kind === 'note' ? [e.pitch] : []));
  return { ...r, sound };
}

// ---------------------------------------------------------------- selection / cursor

/**
 * 空欄タップ：グリッドに吸着。既存音の端がグリッド外でも吸着候補にする。
 * 選択・直前入力を解除。
 */
export function tapBlank(s: Session, laneId: Id, time: Rational): ActionResult {
  const p = project(s);
  let t = floorTo(max(time, ZERO), s.editor.grid);
  // 直前のイベント終端（グリッド外の端）を候補に
  for (const e of laneEvents(p, laneId)) {
    const end = eventEnd(e);
    if (gt(end, t) && le(end, time)) t = end;
  }
  // 既存イベント内に入ってしまう場合はその終端へ
  const inside = eventAt(p, laneId, t);
  if (inside) t = eventEnd(inside);
  return { session: withEditor(s, { cursor: { laneId, time: t }, selection: [], lastInputId: null, targetLaneId: laneId }) };
}

export function tapEvent(s: Session, id: Id, additive = false): ActionResult {
  const e = project(s).events[id];
  if (!e) return { session: s };
  const selection = additive
    ? s.editor.selection.includes(id)
      ? s.editor.selection.filter((x) => x !== id)
      : [...s.editor.selection, id]
    : [id];
  return {
    session: withEditor(s, { selection, cursor: null, lastInputId: null, targetLaneId: e.laneId }),
    ...(e.kind === 'note' && !additive ? { sound: [e.pitch] } : {}),
  };
}

export function clearSelection(s: Session): ActionResult {
  const p = project(s);
  const first = s.editor.selection.map((id) => p.events[id]).find(Boolean);
  const cursor = first ? { laneId: first.laneId, time: eventEnd(first) } : s.editor.cursor;
  return { session: withEditor(s, { selection: [], cursor }) };
}

export function setTargetLane(s: Session, laneId: Id): ActionResult {
  const cursor = s.editor.cursor ? { laneId, time: s.editor.cursor.time } : null;
  return { session: withEditor(s, { targetLaneId: laneId, cursor, lastInputId: null, selection: cursor ? [] : s.editor.selection }) };
}

/** 矢印キー：左右はグリッド単位でカーソル移動（選択中は隣のイベントへ）、上下はレーン移動。 */
export function moveCursor(s: Session, dir: 'left' | 'right' | 'up' | 'down'): ActionResult {
  const p = project(s);
  const lanes = p.lanes.map((l) => l.id);
  const selId = s.editor.selection[0];
  const sel = selId ? p.events[selId] : undefined;
  if (sel && (dir === 'left' || dir === 'right')) {
    const evs = laneEvents(p, sel.laneId);
    const i = evs.findIndex((e) => e.id === sel.id);
    const n = evs[dir === 'left' ? i - 1 : i + 1];
    if (n) return tapEvent(s, n.id);
    return { session: s };
  }
  const cur = s.editor.cursor ?? (sel ? { laneId: sel.laneId, time: sel.onset } : { laneId: s.editor.targetLaneId, time: ZERO });
  if (dir === 'up' || dir === 'down') {
    const i = lanes.indexOf(cur.laneId);
    const j = Math.min(lanes.length - 1, Math.max(0, i + (dir === 'up' ? -1 : 1)));
    return { session: withEditor(s, { cursor: { laneId: lanes[j]!, time: cur.time }, targetLaneId: lanes[j]!, selection: [], lastInputId: null }) };
  }
  const end = totalLength(computeMeasures(p));
  let t = dir === 'left' ? sub(cur.time, s.editor.grid) : add(cur.time, s.editor.grid);
  if (lt(t, ZERO)) t = ZERO;
  if (gt(t, end)) t = end;
  return { session: withEditor(s, { cursor: { laneId: cur.laneId, time: t }, selection: [], lastInputId: null }) };
}

// ---------------------------------------------------------------- edit commands

export function deleteSelection(s: Session): ActionResult {
  const p = project(s);
  const ids = s.editor.selection.length > 0 ? [...s.editor.selection] : s.editor.lastInputId ? [s.editor.lastInputId] : [];
  if (ids.length === 0) return { session: s, message: '削除する音を選んでください' };
  const first = ids.map((id) => p.events[id]).find(Boolean)!;
  return applyCommand(s, deleteEvents(p, ids), {
    selection: [],
    lastInputId: null,
    cursor: { laneId: first.laneId, time: first.onset },
  });
}

/** 選択音をカーソル…ではなく、指定時刻で分割（UI のハサミ）。省略時は中央をグリッドに吸着。 */
export function splitSelection(s: Session, at?: Rational): ActionResult {
  const p = project(s);
  const id = s.editor.selection[0];
  const e = id ? p.events[id] : undefined;
  if (!e || s.editor.selection.length !== 1) return { session: s, message: '分割する音を1つ選んでください' };
  let mid = at;
  if (!mid) {
    const exact = add(e.onset, mul(e.duration, rat(1, 2)));
    const snapped = floorTo(exact, s.editor.grid);
    mid = gt(snapped, e.onset) ? snapped : exact;
  }
  const r = splitEvent(p, e.id, mid);
  return r.ok ? applyCommand(s, r, { selection: [r.firstId] }) : { session: s, message: r.error.message };
}

/** 選択中の音と、同じレーンで直後の音を結合。 */
export function mergeWithNext(s: Session, force = false): ActionResult {
  const p = project(s);
  const id = s.editor.selection[0];
  const e = id ? p.events[id] : undefined;
  if (!e) return { session: s, message: '結合する音を選んでください' };
  const next = laneEvents(p, e.laneId).find((x) => x.onset[0] * eventEnd(e)[1] === eventEnd(e)[0] * x.onset[1]);
  if (!next) return { session: s, message: '直後に隣接した音がありません' };
  return applyCommand(s, mergeEvents(p, e.id, next.id, { dropSecondLyrics: force }), { selection: [e.id] });
}

export function tieWithNext(s: Session): ActionResult {
  const p = project(s);
  const id = s.editor.selection[0];
  const e = id ? p.events[id] : undefined;
  if (!e) return { session: s, message: 'タイを付ける音を選んでください' };
  const next = laneEvents(p, e.laneId).find((x) => x.onset[0] * eventEnd(e)[1] === eventEnd(e)[0] * x.onset[1]);
  if (!next) return { session: s, message: '直後に隣接した音がありません' };
  return applyCommand(s, addTie(p, e.id, next.id));
}

export function fillSelectionLaneWithRests(s: Session): ActionResult {
  const p = project(s);
  const cur = s.editor.cursor;
  if (!cur) return { session: s, message: '空欄をタップしてください' };
  const end = totalLength(computeMeasures(p));
  const m = computeMeasures(p).find((x) => le(x.start, cur.time) && lt(cur.time, add(x.start, x.length)));
  const r = fillRests(p, cur.laneId, m ? m.start : cur.time, m ? add(m.start, m.length) : end);
  return r.ok ? applyCommand(s, r) : { session: s, message: r.error.message };
}

// ---------------------------------------------------------------- settings / history

export function setInputDuration(s: Session, d: WrittenDuration): ActionResult {
  return { session: withEditor(s, { inputDuration: d }) };
}
export function setGrid(s: Session, grid: Rational): ActionResult {
  return { session: withEditor(s, { grid }) };
}
export function setMode(s: Session, mode: InputMode): ActionResult {
  const lane = mode === 'satb' ? (s.editor.satbOrder[0] ?? s.editor.targetLaneId) : s.editor.targetLaneId;
  const cursor = s.editor.cursor ? { laneId: lane, time: s.editor.cursor.time } : s.editor.cursor;
  return { session: withEditor(s, { mode, cursor, targetLaneId: lane }) };
}
export function setAudition(s: Session, on: boolean): ActionResult {
  return { session: withEditor(s, { audition: on }) };
}

/** Undo/Redo 後は存在しない ID の選択を外す。 */
function sanitize(s: Session): Session {
  const p = project(s);
  return withEditor(s, {
    selection: s.editor.selection.filter((id) => p.events[id]),
    lastInputId: s.editor.lastInputId && p.events[s.editor.lastInputId] ? s.editor.lastInputId : null,
  });
}
export function undo(s: Session): ActionResult {
  return { session: sanitize({ ...s, history: historyUndo(s.history) }) };
}
export function redo(s: Session): ActionResult {
  return { session: sanitize({ ...s, history: historyRedo(s.history) }) };
}
export function replaceProject(s: Session, p: Project): ActionResult {
  return { session: { ...createSession(p), editor: { ...createSession(p).editor, inputDuration: s.editor.inputDuration, grid: s.editor.grid } } };
}
