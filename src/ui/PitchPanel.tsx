import { useLayoutEffect, useMemo, useRef } from 'react';
import {
  ALTER_SYMBOLS,
  FIXED_DO_NAMES,
  formatPitch,
  midi,
  pitchEquals,
  STEP_HUES,
  stepIndex,
  type Alter,
  type Pitch,
  type Step,
} from '../domain/pitch';
import { isWholeStepAfter, keyAlter, keyNameJa, resolveDegree, SOLFEGE, type MinorBase, type MovableScale } from '../domain/keys';
import type { Id, KeySignature, Lane } from '../domain/types';
import { useTap } from './useTap';

const LOW_OCTAVE = 1;
const HIGH_OCTAVE = 7;
export const WHITE_W = 64;

interface Key {
  pitch: Pitch;
  left: number;
  row: 'natural' | 'sharp' | 'flat';
  /** 移動ド：階名＋補正の表示。 */
  label: string;
  /** 補助表示（移動ドでは実音名）。 */
  sub: string;
  hueStep: Step;
}

/**
 * 音階に沿って鍵盤を並べる。固定ドはハ長調の音階として同じ処理で作る。
 * 各階名を白鍵位置に、全音の間には上段（下の階名＋1）・下段（上の階名−1）を置く。
 */
function buildKeys(scale: MovableScale, movable: boolean): Key[] {
  const keys: Key[] = [];
  const count = (HIGH_OCTAVE - LOW_OCTAVE + 1) * 7 + 1;
  // 主音の実音オクターブを、LOW_OCTAVE のド付近から始める
  const pitches: Pitch[] = [];
  let octave = LOW_OCTAVE;
  let prevIdx = -1;
  for (let i = 0; i < count + 1; i++) {
    const r = resolveDegree(scale, i, 0)!;
    const idx = stepIndex(r.step);
    if (prevIdx >= 0 && idx <= prevIdx) octave++;
    prevIdx = idx;
    pitches.push({ step: r.step, alter: r.alter, octave });
  }
  // 移動ドの表示：階名＋（長音階からのずれ）。ド基準短調の第3音は「ミ♭」
  const nameOf = (degree: number, delta: number, p: Pitch) => {
    if (!movable) return `${FIXED_DO_NAMES[p.step]}${ALTER_SYMBOLS[p.alter]}`;
    const d = ((degree % 7) + 7) % 7;
    const off = (scale.offsets[d] ?? 0) + delta;
    return `${SOLFEGE[d]}${ALTER_SYMBOLS[off as Alter] ?? ''}`;
  };
  for (let i = 0; i < count; i++) {
    const p = pitches[i]!;
    const degree = i % 7;
    keys.push({ pitch: p, left: i * WHITE_W, row: 'natural', label: nameOf(degree, 0, p), sub: movable ? formatPitch(p) : String(p.octave), hueStep: movable ? (['C', 'D', 'E', 'F', 'G', 'A', 'B'] as Step[])[degree]! : p.step });
    if (i < count - 1 && isWholeStepAfter(scale, degree)) {
      const boundary = (i + 1) * WHITE_W;
      const up = resolveDegree(scale, degree, 1);
      if (up) {
        const pu: Pitch = { step: up.step, alter: up.alter, octave: p.octave };
        keys.push({ pitch: pu, left: boundary, row: 'sharp', label: nameOf(degree, 1, pu), sub: movable ? formatPitch(pu) : '', hueStep: movable ? (['C', 'D', 'E', 'F', 'G', 'A', 'B'] as Step[])[degree]! : pu.step });
      }
      const down = resolveDegree(scale, degree + 1, -1);
      const nextP = pitches[i + 1]!;
      if (down) {
        const pd: Pitch = { step: down.step, alter: down.alter, octave: nextP.octave };
        keys.push({ pitch: pd, left: boundary, row: 'flat', label: nameOf(degree + 1, -1, pd), sub: movable ? formatPitch(pd) : '', hueStep: movable ? (['C', 'D', 'E', 'F', 'G', 'A', 'B'] as Step[])[(degree + 1) % 7]! : pd.step });
      }
    }
  }
  return keys;
}

interface Props {
  lanes: readonly Lane[];
  targetLaneId: Id;
  scale: MovableScale;
  solfege: 'fixed' | 'movable';
  minorBase: MinorBase;
  /** 入力位置の調（調号音の強調・表示用）。 */
  keySig: KeySignature;
  /** 鍵盤を開く位置の基準（選択音があればその音）。 */
  focusPitch: Pitch | null;
  /** 現在の対象音（強調表示）。 */
  activePitch: Pitch | null;
  onPitch(p: Pitch): void;
  onAccidental(delta: number): void;
  onRest(): void;
  onOctave(delta: number): void;
  onLane(id: Id): void;
  onSolfege(s: 'fixed' | 'movable'): void;
  onMinorBase(b: MinorBase): void;
  collapsed: boolean;
  onToggle(): void;
}

export function PitchPanel(props: Props) {
  const { lanes, targetLaneId, focusPitch, activePitch, onPitch, collapsed, scale, solfege, keySig } = props;
  const movable = solfege === 'movable';
  const keys = useMemo(() => buildKeys(scale, movable), [scale, movable]);
  const scroller = useRef<HTMLDivElement>(null);
  const memory = useRef(new Map<Id, number>());
  const lane = lanes.find((l) => l.id === targetLaneId);
  const totalWidth = ((HIGH_OCTAVE - LOW_OCTAVE + 1) * 7 + 1) * WHITE_W;

  /** 音高に最も近い白鍵位置の中心。 */
  const centerLeft = (p: Pitch) => {
    const m = midi(p);
    let best = keys[0]!;
    for (const k of keys) if (k.row === 'natural' && Math.abs(midi(k.pitch) - m) < Math.abs(midi(best.pitch) - m)) best = k;
    return best.left + WHITE_W / 2;
  };

  // 声部切替：選択音付近 > 記憶位置 > 基準音付近
  const focusKey = focusPitch ? `${focusPitch.step}${focusPitch.octave}` : '';
  const scaleKey = `${scale.tonicStep}${scale.tonicAlter}${scale.offsets.join('')}${movable}`;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !lane) return;
    const remembered = memory.current.get(lane.id);
    let left: number;
    if (focusPitch) {
      const c = centerLeft(focusPitch);
      // すでに見えていれば動かさない（入力中に鍵盤が跳ねないように）
      if (c > el.scrollLeft + WHITE_W && c < el.scrollLeft + el.clientWidth - WHITE_W) return;
      left = c - el.clientWidth / 2;
    } else if (remembered !== undefined) left = remembered;
    else left = centerLeft(lane.referencePitch) - el.clientWidth / 2;
    el.scrollLeft = Math.max(0, left);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetLaneId, focusKey, collapsed, scaleKey]);

  const tap = useTap<HTMLDivElement>((e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-key]');
    if (!btn) return;
    const [step, alter, octave] = btn.dataset.key!.split(':');
    onPitch({ step: step as Step, alter: Number(alter) as Alter, octave: Number(octave) });
  });

  const accLabels = movable ? ['−2', '−1', '音階', '+1', '+2'] : ['𝄫', '♭', '♮', '♯', '𝄪'];

  return (
    <div className={`pitch-panel${collapsed ? ' is-collapsed' : ''}`}>
      <div className="pp-bar">
        <div className="pp-lanes" role="radiogroup" aria-label="対象声部">
          {lanes.map((l) => (
            <button
              key={l.id}
              type="button"
              role="radio"
              aria-checked={l.id === targetLaneId}
              className={`chip${l.id === targetLaneId ? ' is-on' : ''}`}
              onClick={() => props.onLane(l.id)}
            >
              {l.name}
            </button>
          ))}
        </div>
        <span className="pp-key-name-label">{keyNameJa(keySig)}</span>
        <div className="seg" role="radiogroup" aria-label="階名">
          {(
            [
              ['fixed', '固定ド'],
              ['movable', '移動ド'],
            ] as const
          ).map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={solfege === v} className={`chip${solfege === v ? ' is-on' : ''}`} onClick={() => props.onSolfege(v)}>
              {label}
            </button>
          ))}
        </div>
        {movable && keySig.mode === 'minor' ? (
          <div className="seg" role="radiogroup" aria-label="短調の階名">
            {(
              [
                ['la', 'ラ基準'],
                ['do', 'ド基準'],
              ] as const
            ).map(([v, label]) => (
              <button key={v} type="button" role="radio" aria-checked={props.minorBase === v} className={`chip${props.minorBase === v ? ' is-on' : ''}`} onClick={() => props.onMinorBase(v)}>
                {label}
              </button>
            ))}
          </div>
        ) : null}
        <button type="button" className="chip" onClick={props.onToggle} aria-expanded={!collapsed}>
          {collapsed ? '鍵盤を開く ▲' : '折り畳む ▼'}
        </button>
      </div>
      {collapsed ? null : (
        <>
          <div
            className="pp-keys"
            ref={scroller}
            onScroll={(e) => memory.current.set(targetLaneId, (e.target as HTMLDivElement).scrollLeft)}
          >
            <div className="pp-keys-inner" style={{ width: totalWidth }} {...tap}>
              {keys.map((k) => {
                const active = activePitch && pitchEquals(activePitch, k.pitch);
                // 固定ド：調号に含まれる派生音を強調
                const inKey = !movable && k.row !== 'natural' && keyAlter(k.pitch.step, keySig.fifths) === k.pitch.alter;
                return (
                  <div
                    key={`${k.row}${k.pitch.step}${k.pitch.alter}${k.pitch.octave}`}
                    data-key={`${k.pitch.step}:${k.pitch.alter}:${k.pitch.octave}`}
                    role="button"
                    aria-label={`${k.label}（${formatPitch(k.pitch)}）`}
                    className={`pp-key pp-${k.row}${active ? ' is-active' : ''}${inKey ? ' is-in-key' : ''}`}
                    style={{
                      left: k.row === 'natural' ? k.left : k.left - 27,
                      ['--hue' as string]: STEP_HUES[k.hueStep],
                    }}
                  >
                    <span className="pp-key-name">{k.label}</span>
                    {k.sub ? <span className="pp-key-oct">{k.sub}</span> : null}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="pp-hint">← 低音　　横スワイプ　　高音 →{movable ? '　　（臨時記号は階名の音階音に対する補正）' : ''}</div>
          <div className="pp-tools">
            {[-2, -1, 0, 1, 2].map((a, i) => (
              <button key={a} type="button" className="tool" onClick={() => props.onAccidental(a)}>
                {accLabels[i]}
              </button>
            ))}
            <button type="button" className="tool" onClick={props.onRest}>
              休符
            </button>
            <button type="button" className="tool" onClick={() => props.onOctave(1)}>
              ↑8ve
            </button>
            <button type="button" className="tool" onClick={() => props.onOctave(-1)}>
              ↓8ve
            </button>
          </div>
        </>
      )}
    </div>
  );
}
