/**
 * 物理キーボードの初期配列（仕様 §3.5）。e.code を使い、配列・IME の影響を受けにくくする。
 */
import type { Alter, Step } from '../domain/pitch';

export type KeyAction =
  | { kind: 'pitch'; step: Step; alter: Alter }
  | { kind: 'octave'; delta: number }
  | { kind: 'rest' }
  | { kind: 'delete' }
  | { kind: 'move'; dir: 'left' | 'right' | 'up' | 'down' }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'escape' };

const NATURALS: Record<string, Step> = { KeyA: 'C', KeyS: 'D', KeyD: 'E', KeyF: 'F', KeyG: 'G', KeyH: 'A', KeyJ: 'B' };
/** 黒鍵位置：シャープ表記 / Shift でフラット表記。 */
const DERIVED: Record<string, [Step, Step]> = {
  KeyW: ['C', 'D'],
  KeyE: ['D', 'E'],
  KeyT: ['F', 'G'],
  KeyY: ['G', 'A'],
  KeyU: ['A', 'B'],
};

/** 音符を入力してはいけない場所（文字入力欄・IME変換中）。 */
export function isTypingTarget(e: KeyboardEvent): boolean {
  if (e.isComposing || e.keyCode === 229) return true;
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
}

export function mapKey(e: KeyboardEvent): KeyAction | null {
  if (isTypingTarget(e)) return null;
  const mod = e.ctrlKey || e.metaKey;
  if (mod) {
    if (e.code === 'KeyZ') return e.shiftKey ? { kind: 'redo' } : { kind: 'undo' };
    if (e.code === 'KeyY') return { kind: 'redo' };
    return null; // ブラウザ既定のショートカットは奪わない
  }
  if (e.altKey) return null;
  // 長押しの自動リピートは既定で無効
  if (e.repeat) return null;
  const n = NATURALS[e.code];
  if (n && !e.shiftKey) return { kind: 'pitch', step: n, alter: 0 };
  const d = DERIVED[e.code];
  if (d) return e.shiftKey ? { kind: 'pitch', step: d[1], alter: -1 } : { kind: 'pitch', step: d[0], alter: 1 };
  switch (e.code) {
    case 'KeyZ':
      return { kind: 'octave', delta: -1 };
    case 'KeyX':
      return { kind: 'octave', delta: 1 };
    case 'Space':
      return { kind: 'rest' };
    case 'Delete':
    case 'Backspace':
      return { kind: 'delete' };
    case 'ArrowLeft':
      return { kind: 'move', dir: 'left' };
    case 'ArrowRight':
      return { kind: 'move', dir: 'right' };
    case 'ArrowUp':
      return { kind: 'move', dir: 'up' };
    case 'ArrowDown':
      return { kind: 'move', dir: 'down' };
    case 'Escape':
      return { kind: 'escape' };
  }
  return null;
}
