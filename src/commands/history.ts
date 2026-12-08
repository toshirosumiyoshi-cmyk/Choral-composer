import type { Project } from '../domain/types';

/**
 * Undo/Redo 履歴。正規データは不変オブジェクトなのでスナップショット方式（構造共有）で保持する。
 * 1回の commit が1トランザクション（複数声部への一括操作も1つ）。
 */
export interface History {
  readonly past: readonly Project[];
  readonly present: Project;
  readonly future: readonly Project[];
}

export const HISTORY_LIMIT = 300;

export function createHistory(project: Project): History {
  return { past: [], present: project, future: [] };
}

/** 新しい状態を確定する。revision を1つ進める。同一オブジェクトなら何もしない。 */
export function commit(h: History, next: Project): History {
  if (next === h.present) return h;
  const stamped: Project = { ...next, revision: h.present.revision + 1 };
  const past = [...h.past, h.present];
  if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT);
  return { past, present: stamped, future: [] };
}

export const canUndo = (h: History) => h.past.length > 0;
export const canRedo = (h: History) => h.future.length > 0;

export function undo(h: History): History {
  const prev = h.past[h.past.length - 1];
  if (!prev) return h;
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] };
}

export function redo(h: History): History {
  const next = h.future[0];
  if (!next) return h;
  return { past: [...h.past, h.present], present: next, future: h.future.slice(1) };
}

/** 読み込み等で履歴を置き換える。 */
export function reset(project: Project): History {
  return createHistory(project);
}
