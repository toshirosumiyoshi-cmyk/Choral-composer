/**
 * 物理キーボードの初期配列（仕様 §3.5）。e.code を使い、配列・IME の影響を受けにくくする。
 *
 * A S D F G H J = 階名 1〜7（固定ドではド〜シ）
 * W E R T Y U I = 隣り合う階名の間（黒鍵位置）。Shift で下側の音のフラット表記。
 *   固定ドでは R（ミ–ファ）と I（シ–ド）は半音なので無効。移動ド・ド基準短調では位置が変わる。
 */
export type KeyAction =
  | { kind: 'degree'; degree: number }
  | { kind: 'derived'; gap: number; lower: boolean }
  | { kind: 'octave'; delta: number }
  | { kind: 'rest' }
  | { kind: 'delete' }
  | { kind: 'move'; dir: 'left' | 'right' | 'up' | 'down' }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'copy' }
  | { kind: 'cut' }
  | { kind: 'paste' }
  | { kind: 'play' }
  | { kind: 'escape' };

const DEGREE_KEYS = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ'];
const GAP_KEYS = ['KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI'];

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
    if (e.altKey) return null;
    switch (e.code) {
      case 'KeyZ':
        return e.shiftKey ? { kind: 'redo' } : { kind: 'undo' };
      case 'KeyY':
        return { kind: 'redo' };
      case 'KeyC':
        return { kind: 'copy' };
      case 'KeyX':
        return { kind: 'cut' };
      case 'KeyV':
        return { kind: 'paste' };
    }
    return null; // ブラウザ既定のショートカットは奪わない
  }
  if (e.altKey) return null;
  // 長押しの自動リピートは既定で無効
  if (e.repeat) return null;
  const d = DEGREE_KEYS.indexOf(e.code);
  if (d >= 0 && !e.shiftKey) return { kind: 'degree', degree: d };
  const g = GAP_KEYS.indexOf(e.code);
  if (g >= 0) return { kind: 'derived', gap: g, lower: e.shiftKey };
  switch (e.code) {
    case 'KeyZ':
      return { kind: 'octave', delta: -1 };
    case 'KeyX':
      return { kind: 'octave', delta: 1 };
    case 'Space':
      return { kind: 'rest' };
    case 'Enter':
      return { kind: 'play' };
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
