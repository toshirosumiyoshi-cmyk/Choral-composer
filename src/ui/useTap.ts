import { useRef } from 'react';

/** 指の移動がこの距離（CSS px）を超えたらタップを取り消す（スクロールと入力の混同防止）。 */
export const TAP_MOVE_THRESHOLD = 10;
const TAP_MAX_MS = 700;

/**
 * Pointer Events によるタップ判定。スクロールでブラウザが pointercancel を送った場合も取り消す。
 * onTap には pointerup のイベントを渡す。
 */
export function useTap<T extends Element>(onTap: (e: React.PointerEvent<T>) => void) {
  const start = useRef<{ x: number; y: number; t: number; id: number } | null>(null);
  return {
    onPointerDown(e: React.PointerEvent<T>) {
      if (e.button !== 0) return;
      start.current = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
    },
    onPointerMove(e: React.PointerEvent<T>) {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_MOVE_THRESHOLD) start.current = null;
    },
    onPointerUp(e: React.PointerEvent<T>) {
      const s = start.current;
      start.current = null;
      if (!s || s.id !== e.pointerId) return;
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) > TAP_MOVE_THRESHOLD) return;
      if (performance.now() - s.t > TAP_MAX_MS) return;
      onTap(e);
    },
    onPointerCancel() {
      start.current = null;
    },
  };
}
