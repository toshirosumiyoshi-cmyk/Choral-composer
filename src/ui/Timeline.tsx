import { useEffect, useMemo, useRef, useState } from 'react';
import { beatLength, computeMeasures, totalLength } from '../domain/measures';
import { eventEnd, laneEvents } from '../domain/project';
import { add, floorTo, gt, lt, rat, roundTo, sub, toNumber, type Rational } from '../domain/rational';
import { formatPitch, STEP_HUES, type Pitch } from '../domain/pitch';
import type { HarmonyWarning } from '../domain/harmonyCheck';
import { tupletEnd } from '../domain/tuplets';
import { lyricCells } from '../domain/lyrics';
import { formatWritten, rationalToWritten, writtenToRational } from '../domain/durations';
import { keyNameJa } from '../domain/keys';
import type { Id, MusicEvent, Project } from '../domain/types';
import type { EditorState } from '../editor/session';
import { moveEvents, resizeStart, type Range } from '../commands/range';
import { resizeEvent } from '../commands/edit';
import { TAP_MOVE_THRESHOLD } from './useTap';
import { MARK_GLYPHS, MARK_LABELS } from '../commands/symbols';

export const LANE_HEIGHT = 60;
const HEADER_HEIGHT = 40;
const HARMONY_HEIGHT = 28;
const DIR_HEIGHT = 24;
const LABEL_WIDTH = 116;

interface Props {
  project: Project;
  editor: EditorState;
  pxPerQuarter: number;
  /** 範囲選択モード（タッチで矩形選択するときに ON）。 */
  rangeMode: boolean;
  /** 再生位置（四分音符）。停止中は null。 */
  playQ: number | null;
  muted: ReadonlySet<Id>;
  solo: ReadonlySet<Id>;
  onTapBlank(laneId: Id, time: Rational): void;
  onTapEvent(id: Id, additive: boolean): void;
  onMove(deltaT: Rational, laneDelta: number): void;
  onResize(id: Id, edge: 'start' | 'end', time: Rational): void;
  onSplit(id: Id, time: Rational): void;
  onSplitMiddle(): void;
  onRange(laneA: Id, tA: Rational, laneB: Id, tB: Rational): void;
  onToggleMute(id: Id): void;
  onToggleSolo(id: Id): void;
  /** 和声の任意警告（表示中のみ）。 */
  warnings: readonly HarmonyWarning[];
  /** 和音入力のプレビュー（カーソル位置に半透明で表示）。 */
  chordGhost: { time: Rational; duration: Rational; notes: { laneId: Id; pitch: Pitch | null }[] } | null;
  /** 和声ラベルの行をタップ（その時刻のラベルを編集）。 */
  onTapHarmony(time: Rational): void;
}

type Drag =
  | { kind: 'pending'; x: number; y: number; pointerId: number; target: Target }
  | { kind: 'move'; x0: number; y0: number; dT: Rational; dL: number; ok: boolean }
  | { kind: 'start' | 'end'; id: Id; t: Rational; ok: boolean }
  | { kind: 'split'; id: Id; t: Rational }
  | { kind: 'range'; laneA: number; tA: Rational; laneB: number; tB: Rational };

type Target =
  | { kind: 'handle'; id: Id; edge: 'start' | 'end' | 'split' }
  | { kind: 'block'; id: Id; selected: boolean }
  | { kind: 'blank' };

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

export function Timeline(props: Props) {
  const { project, editor, pxPerQuarter, rangeMode, playQ } = props;
  const measures = useMemo(() => computeMeasures(project), [project]);
  const end = totalLength(measures);
  const width = toNumber(end) * pxPerQuarter + 160;
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const setD = (d: Drag | null) => {
    dragRef.current = d;
    setDrag(d);
  };
  const x = (t: Rational) => toNumber(t) * pxPerQuarter;
  const laneIds = project.lanes.map((l) => l.id);
  const selected = new Set(editor.selection);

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

  // 再生位置の追従
  useEffect(() => {
    const el = scroller.current;
    if (!el || playQ === null) return;
    const px = playQ * pxPerQuarter + LABEL_WIDTH;
    if (px > el.scrollLeft + el.clientWidth - 80 || px < el.scrollLeft + LABEL_WIDTH) el.scrollLeft = px - LABEL_WIDTH - 40;
  }, [playQ, pxPerQuarter]);

  /** ポインター位置 → (レーン番号, 時刻)。 */
  const locate = (clientX: number, clientY: number) => {
    const r = body.current!.getBoundingClientRect();
    const lane = Math.min(laneIds.length - 1, Math.max(0, Math.floor((clientY - r.top) / LANE_HEIGHT)));
    const q = Math.max(0, (clientX - r.left - LABEL_WIDTH) / pxPerQuarter);
    return { lane, t: rat(Math.round(q * 960), 960) };
  };
  const snap = (t: Rational) => roundTo(t, editor.grid);

  const targetOf = (el: HTMLElement): Target => {
    const h = el.closest<HTMLElement>('[data-handle]');
    if (h) return { kind: 'handle', id: h.dataset.id!, edge: h.dataset.handle as 'start' | 'end' | 'split' };
    const b = el.closest<HTMLElement>('[data-event-id]');
    if (b) return { kind: 'block', id: b.dataset.eventId!, selected: selected.has(b.dataset.eventId!) };
    return { kind: 'blank' };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.tl-label')) return;
    setD({ kind: 'pending', x: e.clientX, y: e.clientY, pointerId: e.pointerId, target: targetOf(e.target as HTMLElement) });
  };

  const beginDrag = (d: Extract<Drag, { kind: 'pending' }>, e: React.PointerEvent<HTMLDivElement>) => {
    const tg = d.target;
    const canCapture = () => {
      try {
        body.current?.setPointerCapture(d.pointerId);
      } catch {
        /* noop */
      }
    };
    if (tg.kind === 'handle') {
      const ev = project.events[tg.id];
      if (!ev) return setD(null);
      canCapture();
      if (tg.edge === 'split') return setD({ kind: 'split', id: tg.id, t: ev.onset });
      return setD({ kind: tg.edge, id: tg.id, t: tg.edge === 'start' ? ev.onset : eventEnd(ev), ok: true });
    }
    if (tg.kind === 'block' && tg.selected) {
      canCapture();
      return setD({ kind: 'move', x0: d.x, y0: d.y, dT: [0, 1], dL: 0, ok: true });
    }
    // 空欄：マウス、または範囲選択モードなら矩形選択。タッチはスクロールに任せる
    if (tg.kind === 'blank' && (rangeMode || e.pointerType === 'mouse')) {
      canCapture();
      const a = locate(d.x, d.y);
      return setD({ kind: 'range', laneA: a.lane, tA: a.t, laneB: a.lane, tB: a.t });
    }
    setD(null);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === 'pending') {
      if (d.pointerId !== e.pointerId) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_MOVE_THRESHOLD) beginDrag(d, e);
      return;
    }
    const loc = locate(e.clientX, e.clientY);
    switch (d.kind) {
      case 'move': {
        const dT = roundTo(rat(Math.round(((e.clientX - d.x0) / pxPerQuarter) * 960), 960), editor.grid);
        const dL = Math.round((e.clientY - d.y0) / LANE_HEIGHT);
        const ok = moveEvents(project, editor.selection, dT, dL).ok;
        setD({ ...d, dT, dL, ok });
        return;
      }
      case 'start':
      case 'end': {
        const t = snap(loc.t);
        const ok =
          d.kind === 'end'
            ? (() => {
                const ev = project.events[d.id]!;
                const dur = sub(t, ev.onset);
                return gt(dur, [0, 1]) && resizeEvent(project, d.id, dur).ok;
              })()
            : resizeStart(project, d.id, t).ok;
        setD({ ...d, t, ok });
        return;
      }
      case 'split': {
        const ev = project.events[d.id]!;
        let t = floorTo(loc.t, editor.grid);
        if (!gt(t, ev.onset)) t = add(ev.onset, editor.grid);
        if (!lt(t, eventEnd(ev))) t = sub(eventEnd(ev), editor.grid);
        setD({ ...d, t });
        return;
      }
      case 'range':
        setD({ ...d, laneB: loc.lane, tB: loc.t });
        return;
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    setD(null);
    if (!d) return;
    if (d.kind === 'pending') {
      // タップ
      const tg = d.target;
      if (tg.kind === 'handle') {
        if (tg.edge === 'split') props.onSplitMiddle();
        return;
      }
      if (tg.kind === 'block') return props.onTapEvent(tg.id, e.shiftKey || e.ctrlKey || e.metaKey);
      const loc = locate(e.clientX, e.clientY);
      return props.onTapBlank(laneIds[loc.lane]!, loc.t);
    }
    switch (d.kind) {
      case 'move':
        if (toNumber(d.dT) !== 0 || d.dL !== 0) props.onMove(d.dT, d.dL);
        return;
      case 'start':
      case 'end':
        props.onResize(d.id, d.kind, d.t);
        return;
      case 'split': {
        const ev = project.events[d.id];
        if (ev && gt(d.t, ev.onset) && lt(d.t, eventEnd(ev))) props.onSplit(d.id, d.t);
        return;
      }
      case 'range':
        props.onRange(laneIds[d.laneA]!, d.tA, laneIds[d.laneB]!, d.tB);
        return;
    }
  };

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
  const warned = new Set(props.warnings.flatMap((w) => w.eventIds));
  const warnTimes = new Map<string, { time: Rational; messages: string[] }>();
  for (const w of props.warnings) {
    const k = `${w.time[0]}/${w.time[1]}`;
    const cur = warnTimes.get(k) ?? { time: w.time, messages: [] };
    cur.messages.push(w.message);
    warnTimes.set(k, cur);
  }
  const lyricOf = lyricCells(project, editor.lyricVerse);
  const single = editor.selection.length === 1 ? project.events[editor.selection[0]!] : undefined;

  // ドラッグのプレビュー（ゴースト）
  const ghosts: { laneIndex: number; left: number; width: number; ok: boolean; label?: string }[] = [];
  if (drag?.kind === 'move') {
    for (const id of editor.selection) {
      const ev = project.events[id];
      if (!ev) continue;
      ghosts.push({ laneIndex: laneIds.indexOf(ev.laneId) + drag.dL, left: x(add(ev.onset, drag.dT)), width: x(ev.duration), ok: drag.ok });
    }
  }
  if (drag && (drag.kind === 'start' || drag.kind === 'end')) {
    const ev = project.events[drag.id];
    if (ev) {
      const s = drag.kind === 'start' ? drag.t : ev.onset;
      const en = drag.kind === 'end' ? drag.t : eventEnd(ev);
      if (gt(en, s)) ghosts.push({ laneIndex: laneIds.indexOf(ev.laneId), left: x(s), width: x(sub(en, s)), ok: drag.ok, label: durationLabel(sub(en, s)) });
    }
  }
  const rangeRect = (r: Range | null) => {
    if (!r) return null;
    const i = laneIds.indexOf(r.laneIds[0]!);
    return { top: i * LANE_HEIGHT, height: r.laneIds.length * LANE_HEIGHT, left: LABEL_WIDTH + x(r.start), width: x(sub(r.end, r.start)) };
  };
  const live =
    drag?.kind === 'range'
      ? (() => {
          const lo = Math.min(drag.laneA, drag.laneB);
          const hi = Math.max(drag.laneA, drag.laneB);
          const a = lt(drag.tA, drag.tB) ? drag.tA : drag.tB;
          const b = lt(drag.tA, drag.tB) ? drag.tB : drag.tA;
          return { top: lo * LANE_HEIGHT, height: (hi - lo + 1) * LANE_HEIGHT, left: LABEL_WIDTH + x(a), width: Math.max(2, x(sub(b, a))) };
        })()
      : rangeRect(editor.range);

  return (
    <div className={`timeline${rangeMode ? ' is-range-mode' : ''}`} ref={scroller}>
      <div className="timeline-inner" style={{ width: width + LABEL_WIDTH }}>
        <div className="tl-header" style={{ height: HEADER_HEIGHT }}>
          <div className="tl-corner" style={{ width: LABEL_WIDTH }}>小節</div>
          <div className="tl-measures" style={{ width }}>
            {measures.map((m) => (
              <div key={m.number} className="tl-measure-label" style={{ left: x(m.start) }}>
                <b>{m.number}</b>
                {m.number === 1 || m.keyChanged ? <span>{keyNameJa(m.key)}</span> : null}
                {m.number === 1 || m.meterChanged ? (
                  <span>
                    {m.meter.beats}/{m.meter.beatType}
                  </span>
                ) : null}
                {m.rehearsal ? <span className="tl-rehearsal">{m.rehearsal}</span> : null}
                {(() => {
                  const d = project.measures[m.number - 1];
                  if (!d) return null;
                  return (
                    <>
                      {d.repeatStart ? <span className="tl-struct" aria-label="反復開始">𝄆</span> : null}
                      {d.ending ? <span className="tl-struct tl-ending" aria-label={`番括弧${d.ending}`}>{d.ending}.</span> : null}
                      {d.tempo ? <span className="tl-struct">♩={d.tempo}</span> : null}
                      {d.repeatEnd ? <span className="tl-struct tl-repeat-end" aria-label="反復終了">𝄇{d.repeatEnd > 2 ? `×${d.repeatEnd}` : ''}</span> : null}
                    </>
                  );
                })()}
              </div>
            ))}
          </div>
        </div>
        <div className="tl-harmony" style={{ height: HARMONY_HEIGHT }}>
          <div className="tl-corner" style={{ width: LABEL_WIDTH }}>和声</div>
          <div
            className="tl-harmony-row"
            style={{ width }}
            onClick={(e) => {
              const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
              const q = Math.max(0, (e.clientX - r.left) / pxPerQuarter);
              const t = floorTo(rat(Math.round(q * 960), 960), editor.grid);
              const hit = project.harmonies.find((h) => {
                const hx = x(h.time);
                return e.clientX - r.left >= hx - 4 && e.clientX - r.left <= hx + 48;
              });
              props.onTapHarmony(hit ? hit.time : t);
            }}
          >
            {project.harmonies.map((h) => (
              <span key={h.id} className="tl-harmony-label" style={{ left: x(h.time) }}>
                {h.label}
              </span>
            ))}
            {[...warnTimes.values()].map((w) => (
              <span key={`w${w.time.join('/')}`} className="tl-warn" style={{ left: x(w.time) }} title={w.messages.join('\n')} aria-label={w.messages.join('、')}>
                !
              </span>
            ))}
          </div>
        </div>
        <div className="tl-dirs" style={{ height: DIR_HEIGHT }}>
          <div className="tl-corner" style={{ width: LABEL_WIDTH }}>記号</div>
          <div className="tl-dirs-row" style={{ width }}>
            {project.directions.map((d) => {
              const lane = d.target === 'all' ? '' : (project.lanes.find((l) => l.id === d.target)?.name ?? d.target);
              const label =
                d.kind === 'segno' ? '𝄋' : d.kind === 'coda' ? '𝄌' : d.kind === 'pedal' ? 'Ped.' : d.kind === 'wedge' ? (d.value === 'crescendo' ? 'cresc.' : 'dim.') : d.value;
              const span = d.end ? Math.max(8, x(sub(d.end, d.time))) : undefined;
              return (
                <span
                  key={d.id}
                  className={`tl-dir tl-dir-${d.kind}${d.kind === 'wedge' ? ` is-${d.value}` : ''}${span !== undefined ? ' is-span' : ''}`}
                  style={{ left: x(d.time), ...(span !== undefined ? { width: span } : {}) }}
                  title={lane ? `${label}（${lane}）` : label}
                >
                  {d.kind === 'wedge' ? (
                    <svg viewBox="0 0 100 16" preserveAspectRatio="none" width="100%" height="16" aria-label={label}>
                      <polyline
                        points={d.value === 'crescendo' ? '100,2 0,8 100,14' : '0,2 100,8 0,14'}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        vectorEffect="non-scaling-stroke"
                      />
                    </svg>
                  ) : (
                    label
                  )}
                  {lane ? <small>{lane}</small> : null}
                </span>
              );
            })}
          </div>
        </div>
        <div
          className="tl-body"
          ref={body}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setD(null)}
        >
          {project.lanes.map((lane) => {
            const evs = laneEvents(project, lane.id);
            const isTarget = editor.targetLaneId === lane.id;
            const isMuted = props.muted.has(lane.id);
            const isSolo = props.solo.has(lane.id);
            return (
              <div key={lane.id} className={`tl-row${isMuted ? ' is-muted' : ''}`} style={{ height: LANE_HEIGHT }}>
                <div className={`tl-label${isTarget ? ' is-target' : ''}`} style={{ width: LABEL_WIDTH }}>
                  <span className="tl-label-name">{lane.name}</span>
                  <span className="tl-ms">
                    <button type="button" className={`tl-ms-btn${isMuted ? ' is-on' : ''}`} aria-pressed={isMuted} aria-label={`${lane.name}をミュート`} onClick={() => props.onToggleMute(lane.id)}>
                      M
                    </button>
                    <button type="button" className={`tl-ms-btn${isSolo ? ' is-on' : ''}`} aria-pressed={isSolo} aria-label={`${lane.name}をソロ`} onClick={() => props.onToggleSolo(lane.id)}>
                      S
                    </button>
                  </span>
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
                    const showHandles = single?.id === e.id && !drag;
                    return (
                      <div
                        key={e.id}
                        data-event-id={e.id}
                        className={`tl-block${e.kind === 'rest' ? ' is-rest' : ''}${isSel ? ' is-selected' : ''}${isLast ? ' is-last' : ''}${drag?.kind === 'move' && isSel ? ' is-dragging' : ''}${warned.has(e.id) ? ' is-warn' : ''}`}
                        style={{ left: x(e.onset) + 1, width: w, background: bg, color: fg }}
                      >
                        <span className="tl-block-name">{e.kind === 'note' ? formatPitch(e.pitch) : '休'}</span>
                        {isSel ? <span className="tl-block-dur">{durationLabel(e.duration)}</span> : null}
                        {(() => {
                          const c = lyricOf.get(e.id);
                          if (!c) return editor.mode === 'lyric' && e.kind === 'note' ? <span className="tl-block-lyric is-empty">·</span> : null;
                          return c.extend ? (
                            <span className="tl-block-lyric is-extend" aria-label="メリスマ" />
                          ) : (
                            <span className="tl-block-lyric">{c.text}{c.hyphen ? ' -' : ''}</span>
                          );
                        })()}
                        {e.kind === 'note' && e.marks?.length ? <span className="tl-marks" aria-label={e.marks.map((k) => MARK_LABELS[k]).join('・')}>{e.marks.map((k) => MARK_GLYPHS[k]).join('')}</span> : null}
                        {tieFrom.has(e.id) ? <span className="tl-tie" aria-label="タイ">‿</span> : null}
                        {showHandles ? (
                          <>
                            <span className="tl-handle tl-handle-start" data-handle="start" data-id={e.id} aria-label="開始位置を伸縮" />
                            <span className="tl-handle tl-handle-end" data-handle="end" data-id={e.id} aria-label="終わりを伸縮" />
                            <span className="tl-handle tl-handle-split" data-handle="split" data-id={e.id} role="button" aria-label="ハサミ（横にドラッグして分割、タップで中央を分割）">
                              ✂
                            </span>
                          </>
                        ) : null}
                      </div>
                    );
                  })}
                  {project.tuplets
                    .filter((t) => t.laneId === lane.id)
                    .map((t) => (
                      <div key={t.id} className="tl-tuplet" style={{ left: x(t.onset) + 1, width: Math.max(8, x(sub(tupletEnd(t), t.onset)) - 2) }}>
                        <span>{t.actual === 3 && t.normal === 2 ? '3' : `${t.actual}:${t.normal}`}</span>
                      </div>
                    ))}
                  {project.slurs.map((sl) => {
                    const a = project.events[sl.start];
                    const b = project.events[sl.end];
                    if (!a || !b || a.laneId !== lane.id) return null;
                    const left = x(a.onset) + x(a.duration) / 2;
                    const right = x(b.onset) + x(b.duration) / 2;
                    return <div key={sl.id} className="tl-slur" style={{ left, width: Math.max(10, right - left) }} aria-label="スラー" />;
                  })}
                  {props.chordGhost && props.chordGhost.notes.some((n) => n.laneId === lane.id)
                    ? (() => {
                        const n = props.chordGhost.notes.find((y) => y.laneId === lane.id)!;
                        return (
                          <div className="tl-chord-ghost" style={{ left: x(props.chordGhost.time) + 1, width: Math.max(10, x(props.chordGhost.duration) - 2) }}>
                            {n.pitch ? formatPitch(n.pitch) : '休'}
                          </div>
                        );
                      })()
                    : null}
                  {/* 小節線は音符の上に描き、小節をまたぐ論理音の境界を示す */}
                  {measures.map((m) => (
                    <div key={`b${m.number}`} className="tl-barline-over" style={{ left: x(m.start) }} />
                  ))}
                  {editor.cursor && editor.cursor.laneId === lane.id ? (
                    <div className="tl-cursor" style={{ left: x(editor.cursor.time) }}>
                      <div className="tl-cursor-ghost" style={{ width: x(writtenToRational(editor.inputDuration)) }} />
                    </div>
                  ) : null}
                  {drag?.kind === 'split' && project.events[drag.id]?.laneId === lane.id
                    ? (() => {
                        const ev = project.events[drag.id]!;
                        return (
                          <div className="tl-cutline" style={{ left: x(drag.t) }}>
                            <span className="tl-cut-label tl-cut-left">{durationLabel(sub(drag.t, ev.onset))}</span>
                            <span className="tl-cut-label tl-cut-right">{durationLabel(sub(eventEnd(ev), drag.t))}</span>
                          </div>
                        );
                      })()
                    : null}
                </div>
              </div>
            );
          })}
          {ghosts.map((g, i) =>
            g.laneIndex >= 0 && g.laneIndex < laneIds.length ? (
              <div
                key={i}
                className={`tl-ghost${g.ok ? '' : ' is-bad'}`}
                style={{ top: g.laneIndex * LANE_HEIGHT + 6, height: LANE_HEIGHT - 12, left: LABEL_WIDTH + g.left + 1, width: Math.max(6, g.width - 2) }}
              >
                {g.label ?? ''}
              </div>
            ) : null,
          )}
          {live ? <div className="tl-range" style={live} /> : null}
          {playQ !== null ? <div className="tl-playhead" style={{ left: LABEL_WIDTH + playQ * pxPerQuarter }} /> : null}
        </div>
      </div>
    </div>
  );
}
