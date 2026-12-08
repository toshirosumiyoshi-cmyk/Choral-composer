import { useLayoutEffect, useMemo, useRef } from 'react';
import { ALTER_SYMBOLS, diatonicNumber, FIXED_DO_NAMES, pitchEquals, STEP_HUES, STEPS, type Alter, type Pitch, type Step } from '../domain/pitch';
import type { Id, Lane } from '../domain/types';
import { useTap } from './useTap';

const LOW_OCTAVE = 1;
const HIGH_OCTAVE = 7;
export const WHITE_W = 64;

/** 派生音ボタンを置く白鍵の右隣（ミ–ファ、シ–ドの間には置かない）。 */
const HAS_SHARP: Record<Step, boolean> = { C: true, D: true, E: false, F: true, G: true, A: true, B: false };

interface Key {
  pitch: Pitch;
  left: number;
  row: 'natural' | 'sharp' | 'flat';
}

function buildKeys(): Key[] {
  const keys: Key[] = [];
  let i = 0;
  for (let oct = LOW_OCTAVE; oct <= HIGH_OCTAVE; oct++) {
    for (const step of STEPS) {
      keys.push({ pitch: { step, alter: 0, octave: oct }, left: i * WHITE_W, row: 'natural' });
      if (HAS_SHARP[step]) {
        const next = STEPS[(STEPS.indexOf(step) + 1) % 7]!;
        const boundary = (i + 1) * WHITE_W;
        keys.push({ pitch: { step, alter: 1, octave: oct }, left: boundary, row: 'sharp' });
        keys.push({ pitch: { step: next, alter: -1, octave: oct }, left: boundary, row: 'flat' });
      }
      i++;
    }
  }
  keys.push({ pitch: { step: 'C', alter: 0, octave: HIGH_OCTAVE + 1 }, left: i * WHITE_W, row: 'natural' });
  return keys;
}

function centerLeft(p: Pitch): number {
  return (diatonicNumber(p) - LOW_OCTAVE * 7) * WHITE_W + WHITE_W / 2;
}

interface Props {
  lanes: readonly Lane[];
  targetLaneId: Id;
  /** 鍵盤を開く位置の基準（選択音があればその音）。 */
  focusPitch: Pitch | null;
  /** 現在の対象音（強調表示）。 */
  activePitch: Pitch | null;
  onPitch(p: Pitch): void;
  onAlter(a: Alter): void;
  onRest(): void;
  onOctave(delta: number): void;
  onLane(id: Id): void;
  collapsed: boolean;
  onToggle(): void;
}

export function PitchPanel(props: Props) {
  const { lanes, targetLaneId, focusPitch, activePitch, onPitch, collapsed } = props;
  const keys = useMemo(buildKeys, []);
  const scroller = useRef<HTMLDivElement>(null);
  const memory = useRef(new Map<Id, number>());
  const lane = lanes.find((l) => l.id === targetLaneId);
  const totalWidth = ((HIGH_OCTAVE - LOW_OCTAVE + 1) * 7 + 1) * WHITE_W;

  // 声部切替：選択音付近 > 記憶位置 > 基準音付近
  const focusKey = focusPitch ? `${focusPitch.step}${focusPitch.octave}` : '';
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
  }, [targetLaneId, focusKey, collapsed]);

  const tap = useTap<HTMLDivElement>((e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-key]');
    if (!btn) return;
    const [step, alter, octave] = btn.dataset.key!.split(':');
    onPitch({ step: step as Step, alter: Number(alter) as Alter, octave: Number(octave) });
  });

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
        <span className="pp-mode">固定ド</span>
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
                const name = `${FIXED_DO_NAMES[k.pitch.step]}${ALTER_SYMBOLS[k.pitch.alter]}`;
                return (
                  <div
                    key={`${k.pitch.step}${k.pitch.alter}${k.pitch.octave}`}
                    data-key={`${k.pitch.step}:${k.pitch.alter}:${k.pitch.octave}`}
                    role="button"
                    aria-label={`${name}${k.pitch.octave}`}
                    className={`pp-key pp-${k.row}${active ? ' is-active' : ''}`}
                    style={{
                      left: k.row === 'natural' ? k.left : k.left - 27,
                      ['--hue' as string]: STEP_HUES[k.pitch.step],
                    }}
                  >
                    <span className="pp-key-name">{name}</span>
                    {k.row === 'natural' ? <span className="pp-key-oct">{k.pitch.octave}</span> : null}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="pp-hint">← 低音　　横スワイプ　　高音 →</div>
          <div className="pp-tools">
            {([-2, -1, 0, 1, 2] as Alter[]).map((a) => (
              <button key={a} type="button" className="tool" onClick={() => props.onAlter(a)}>
                {a === 0 ? '♮' : ALTER_SYMBOLS[a]}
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
