import { useEffect, useMemo, useRef } from 'react';
import { computeMeasures, beatLength, totalLength } from '../domain/measures';
import { laneEvents } from '../domain/project';
import { add, lt, rat, toNumber, type Rational } from '../domain/rational';
import { formatPitch, STEP_HUES } from '../domain/pitch';
import { rationalToWritten, formatWritten, writtenToRational } from '../domain/durations';
import type { Id, MusicEvent, Project } from '../domain/types';
import type { EditorState } from '../editor/session';
import { useTap } from './useTap';

const KEY_NAMES: Record<string, string> = {
  '0': 'ハ', '1': 'ト', '2': 'ニ', '3': 'イ', '4': 'ホ', '5': 'ロ', '6': '嬰ヘ', '7': '嬰ハ',
  '-1': 'ヘ', '-2': '変ロ', '-3': '変ホ', '-4': '変イ', '-5': '変ニ', '-6': '変ト', '-7': '変ハ',
};
const MINOR_NAMES: Record<string, string> = {
  '0': 'イ', '1': 'ホ', '2': 'ロ', '3': '嬰ヘ', '4': '嬰ハ', '5': '嬰ト', '6': '嬰ニ', '7': '嬰イ',
  '-1': 'ニ', '-2': 'ト', '-3': 'ハ', '-4': 'ヘ', '-5': '変ロ', '-6': '変ホ', '-7': '変イ',
};

export const LANE_HEIGHT = 56;
const HEADER_HEIGHT = 40;
const LABEL_WIDTH = 56;

interface Props {
  project: Project;
  editor: EditorState;
  pxPerQuarter: number;
  onTapBlank(laneId: Id, time: Rational): void;
  onTapEvent(id: Id, additive: boolean): void;
}

function blockColor(e: MusicEvent): { bg: string; fg: string } {
  if (e.kind === 'rest') return { bg: 'var(--rest-bg)', fg: 'var(--fg-muted)' };
  const hue = STEP_HUES[e.pitch.step];
  const light = Math.min(82, Math.max(52, 50 + (e.pitch.octave - 2) * 6));
  return { bg: `hsl(${hue} 70% ${light}%)`, fg: '#111' };
}

function durationLabel(d: Rational): string {
  const w = rationalToWritten(d);
  return w ? formatWritten(w) : `${d[0]}/${d[1]}拍`;
}

export function Timeline({ project, editor, pxPerQuarter, onTapBlank, onTapEvent }: Props) {
  const measures = useMemo(() => computeMeasures(project), [project]);
  const end = totalLength(measures);
  const width = toNumber(end) * pxPerQuarter + 160;
  const scroller = useRef<HTMLDivElement>(null);
  const x = (t: Rational) => toNumber(t) * pxPerQuarter;

  // 入力位置が画面内に残るよう自動スクロール
  useEffect(() => {
    const el = scroller.current;
    const c = editor.cursor;
    if (!el || !c) return;
    const cx = x(c.time) + LABEL_WIDTH;
    if (cx < el.scrollLeft + LABEL_WIDTH + 24 || cx > el.scrollLeft + el.clientWidth - 120) {
      el.scrollTo({ left: Math.max(0, cx - el.clientWidth / 3), behavior: 'smooth' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor.cursor, pxPerQuarter]);

  const tap = useTap<HTMLDivElement>((e) => {
    const target = e.target as HTMLElement;
    const block = target.closest<HTMLElement>('[data-event-id]');
    if (block) {
      onTapEvent(block.dataset.eventId!, e.shiftKey || e.ctrlKey || e.metaKey);
      return;
    }
    const lane = target.closest<HTMLElement>('[data-lane-id]');
    if (!lane) return;
    const rect = lane.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const q = Math.max(0, px / pxPerQuarter);
    // 1/960 拍で有理数化してから吸着はコントローラに任せる
    onTapBlank(lane.dataset.laneId!, rat(Math.round(q * 960), 960));
  });

  // 拍線・グリッド線
  const lines: { left: number; kind: 'bar' | 'beat' | 'grid' }[] = [];
  for (const m of measures) {
    const mEnd = add(m.start, m.length);
    lines.push({ left: x(m.start), kind: 'bar' });
    const beat = beatLength(m.meter);
    for (let t = add(m.start, editor.grid); lt(t, mEnd); t = add(t, editor.grid)) {
      const off = toNumber(t) - toNumber(m.start);
      const isBeat = Math.abs(off / toNumber(beat) - Math.round(off / toNumber(beat))) < 1e-9;
      lines.push({ left: x(t), kind: isBeat ? 'beat' : 'grid' });
    }
  }
  lines.push({ left: x(end), kind: 'bar' });

  const tieFrom = new Set(project.ties.map((t) => t.from));
  const lyricOf = new Map(project.lyrics.filter((l) => l.verse === 1).map((l) => [l.noteId, l.text]));
  const selected = new Set(editor.selection);

  return (
    <div className="timeline" ref={scroller}>
      <div className="timeline-inner" style={{ width: width + LABEL_WIDTH }}>
        <div className="tl-header" style={{ height: HEADER_HEIGHT }}>
          <div className="tl-corner" style={{ width: LABEL_WIDTH }}>小節</div>
          <div className="tl-measures" style={{ width }}>
            {measures.map((m) => (
              <div key={m.number} className="tl-measure-label" style={{ left: x(m.start) }}>
                <b>{m.number}</b>
                {m.number === 1 || m.keyChanged ? (
                  <span>{m.key.mode === 'major' ? `${KEY_NAMES[String(m.key.fifths)]}長調` : `${MINOR_NAMES[String(m.key.fifths)]}短調`}</span>
                ) : null}
                {m.number === 1 || m.meterChanged ? (
                  <span>
                    {m.meter.beats}/{m.meter.beatType}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        </div>
        <div className="tl-body" {...tap}>
          {project.lanes.map((lane) => {
            const evs = laneEvents(project, lane.id);
            const isTarget = editor.targetLaneId === lane.id;
            return (
              <div key={lane.id} className="tl-row" style={{ height: LANE_HEIGHT }}>
                <div className={`tl-label${isTarget ? ' is-target' : ''}`} style={{ width: LABEL_WIDTH }}>
                  {lane.name}
                </div>
                <div className="tl-lane" data-lane-id={lane.id} style={{ width }}>
                  {lines.map((l, i) => (
                    <div key={i} className={`tl-line tl-line-${l.kind}`} style={{ left: l.left }} />
                  ))}
                  {evs.map((e) => {
                    const { bg, fg } = blockColor(e);
                    const isSel = selected.has(e.id);
                    const isLast = editor.lastInputId === e.id;
                    const w = Math.max(6, x(e.duration) - 2);
                    return (
                      <div
                        key={e.id}
                        data-event-id={e.id}
                        className={`tl-block${e.kind === 'rest' ? ' is-rest' : ''}${isSel ? ' is-selected' : ''}${isLast ? ' is-last' : ''}`}
                        style={{ left: x(e.onset) + 1, width: w, background: bg, color: fg }}
                        title={e.kind === 'note' ? formatPitch(e.pitch) : '休符'}
                      >
                        <span className="tl-block-name">{e.kind === 'note' ? formatPitch(e.pitch) : '休'}</span>
                        {isSel ? <span className="tl-block-dur">{durationLabel(e.duration)}</span> : null}
                        {lyricOf.has(e.id) ? <span className="tl-block-lyric">{lyricOf.get(e.id)}</span> : null}
                        {tieFrom.has(e.id) ? <span className="tl-tie" aria-label="タイ">‿</span> : null}
                      </div>
                    );
                  })}
                  {/* 小節線は音符の上に描き、小節をまたぐ論理音の境界を示す */}
                  {measures.map((m) => (
                    <div key={`b${m.number}`} className="tl-barline-over" style={{ left: x(m.start) }} />
                  ))}
                  {editor.cursor && editor.cursor.laneId === lane.id ? (
                    <div className="tl-cursor" style={{ left: x(editor.cursor.time) }}>
                      <div className="tl-cursor-ghost" style={{ width: x(writtenToRational(editor.inputDuration)) }} />
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
