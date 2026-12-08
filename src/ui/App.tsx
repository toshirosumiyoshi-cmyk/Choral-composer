import { useCallback, useEffect, useRef, useState } from 'react';
import { createProject } from '../domain/project';
import { rat, type Rational } from '../domain/rational';
import type { Alter, Pitch } from '../domain/pitch';
import type { Id, Project, WrittenDuration } from '../domain/types';
import { canRedo, canUndo } from '../commands/history';
import * as S from '../editor/session';
import { playPitches } from '../playback/audition';
import { loadCurrent, saveCurrent, saveSnapshot } from '../storage/autosave';
import { deserializeProject, serializeProject } from '../storage/json';
import { Timeline } from './Timeline';
import { PitchPanel } from './PitchPanel';
import { mapKey } from './keyboard';

type Action = (s: S.Session, force: boolean) => S.ActionResult;

const DURATIONS: { d: WrittenDuration['denominator']; label: string }[] = [
  { d: 1, label: '𝅝' },
  { d: 2, label: '𝅗𝅥' },
  { d: 4, label: '♩' },
  { d: 8, label: '♪' },
  { d: 16, label: '𝅘𝅥𝅯' },
  { d: 32, label: '𝅘𝅥𝅰' },
];
const GRIDS: { label: string; value: Rational }[] = [
  { label: '1/4', value: rat(1) },
  { label: '1/8', value: rat(1, 2) },
  { label: '1/16', value: rat(1, 4) },
  { label: '1/32', value: rat(1, 8) },
];

export function App() {
  const [session, setSession] = useState<S.Session>(() => S.createSession(createProject({ piano: true })));
  const [message, setMessage] = useState('空欄をタップして、下の鍵盤で音を入力します');
  const [zoom, setZoom] = useState(64);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const ref = useRef(session);
  ref.current = session;
  const fileInput = useRef<HTMLInputElement>(null);

  const project = session.history.present;
  const editor = session.editor;

  /** すべての操作はここを通す：確認→force 再実行、メッセージ、試聴。 */
  const run = useCallback((action: Action) => {
    let r = action(ref.current, false);
    if (r.confirm) {
      if (!window.confirm(r.confirm)) return;
      r = action(ref.current, true);
    }
    ref.current = r.session;
    setSession(r.session);
    setMessage(r.message ?? '');
    if (r.sound && r.session.editor.audition) playPitches(r.sound);
  }, []);

  // 起動時に自動保存から復元
  useEffect(() => {
    loadCurrent()
      .then((p) => {
        if (p) {
          const s = S.replaceProject(ref.current, p).session;
          ref.current = s;
          setSession(s);
          setMessage('前回の続きから開きました');
        }
      })
      .catch((e: Error) => setMessage(`自動保存を読み込めませんでした: ${e.message}`))
      .finally(() => setLoaded(true));
  }, []);

  // 自動保存（デバウンス）とスナップショット
  useEffect(() => {
    if (!loaded) return;
    const t = window.setTimeout(() => {
      saveCurrent(project).catch((e: Error) => setMessage(`自動保存に失敗: ${e.message}`));
    }, 600);
    return () => window.clearTimeout(t);
  }, [project, loaded]);
  useEffect(() => {
    const t = window.setInterval(() => void saveSnapshot(ref.current.history.present).catch(() => undefined), 5 * 60_000);
    return () => window.clearInterval(t);
  }, []);

  // 物理キーボード
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = mapKey(e);
      if (!a) return;
      e.preventDefault();
      switch (a.kind) {
        case 'pitch':
          return run((s, f) => S.inputPitchClass(s, a.step, a.alter, f));
        case 'octave':
          return run((s, f) => S.applyOctave(s, a.delta, f));
        case 'rest':
          return run((s) => S.inputRest(s));
        case 'delete':
          return run((s) => S.deleteSelection(s));
        case 'move':
          return run((s) => S.moveCursor(s, a.dir));
        case 'undo':
          return run((s) => S.undo(s));
        case 'redo':
          return run((s) => S.redo(s));
        case 'escape':
          return run((s) => S.clearSelection(s));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [run]);

  const selectedNote = editor.selection.length === 1 ? project.events[editor.selection[0]!] : undefined;
  const lastNote = editor.lastInputId ? project.events[editor.lastInputId] : undefined;
  const activePitch: Pitch | null =
    selectedNote?.kind === 'note' ? selectedNote.pitch : lastNote?.kind === 'note' ? lastNote.pitch : null;

  const exportJson = () => {
    const blob = new Blob([serializeProject(project)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${project.metadata.title || 'score'}.choral.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setMessage('JSON を書き出しました');
  };
  const importJson = async (file: File) => {
    try {
      const p = deserializeProject(await file.text());
      run((s) => ({ ...S.replaceProject(s, p), message: `${file.name} を開きました` }));
    } catch (e) {
      setMessage(`読み込めません: ${(e as Error).message}`);
    }
  };
  const newProject = () => {
    if (!window.confirm('新しい曲を作ります。今の曲は自動保存から消えます（必要なら先に JSON 保存してください）。')) return;
    run((s) => S.replaceProject(s, createProject({ piano: true })));
  };
  const setTitle = (title: string) => {
    const p: Project = { ...project, metadata: { ...project.metadata, title } };
    // タイトル変更は Undo 対象外の軽微な変更として扱う
    const s = { ...ref.current, history: { ...ref.current.history, present: p } };
    ref.current = s;
    setSession(s);
  };

  return (
    <div className="app">
      <header className="toolbar">
        <input className="title" value={project.metadata.title} onChange={(e) => setTitle(e.target.value)} aria-label="曲名" />
        <button type="button" className="tool" onClick={newProject}>新規</button>
        <button type="button" className="tool" onClick={exportJson}>保存</button>
        <button type="button" className="tool" onClick={() => fileInput.current?.click()}>開く</button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importJson(f);
            e.target.value = '';
          }}
        />
        <span className="sep" />
        <button type="button" className="tool" disabled={!canUndo(session.history)} onClick={() => run((s) => S.undo(s))}>
          ↶ 戻す
        </button>
        <button type="button" className="tool" disabled={!canRedo(session.history)} onClick={() => run((s) => S.redo(s))}>
          ↷ やり直す
        </button>
        <span className="sep" />
        <label className="toggle">
          <input type="checkbox" checked={editor.audition} onChange={(e) => run((s) => S.setAudition(s, e.target.checked))} />
          試聴
        </label>
        <span className="status-todo" title="Phase 2 で実装">再生・XML出力（準備中）</span>
      </header>

      <div className="toolbar toolbar-2">
        <div className="seg" role="radiogroup" aria-label="入力モード">
          {(
            [
              ['melody', '旋律'],
              ['satb', '四声'],
            ] as const
          ).map(([m, label]) => (
            <button key={m} type="button" role="radio" aria-checked={editor.mode === m} className={`chip${editor.mode === m ? ' is-on' : ''}`} onClick={() => run((s) => S.setMode(s, m))}>
              {label}
            </button>
          ))}
          <button type="button" className="chip" disabled title="Phase 3 で実装">和音</button>
        </div>
        <span className="sep" />
        <span className="lbl">入力音価</span>
        <div className="seg" role="radiogroup" aria-label="入力音価">
          {DURATIONS.map(({ d, label }) => (
            <button
              key={d}
              type="button"
              role="radio"
              aria-checked={editor.inputDuration.denominator === d}
              aria-label={`${d}分音符`}
              className={`chip dur${editor.inputDuration.denominator === d ? ' is-on' : ''}`}
              onClick={() => run((s) => S.setInputDuration(s, { denominator: d, dots: s.editor.inputDuration.dots }))}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={editor.inputDuration.dots > 0}
            className={`chip${editor.inputDuration.dots > 0 ? ' is-on' : ''}`}
            onClick={() =>
              run((s) => S.setInputDuration(s, { ...s.editor.inputDuration, dots: ((s.editor.inputDuration.dots + 1) % 3) as 0 | 1 | 2 }))
            }
          >
            {editor.inputDuration.dots === 2 ? '複付点' : '付点'}
          </button>
        </div>
        <span className="sep" />
        <span className="lbl">グリッド</span>
        <select
          value={GRIDS.findIndex((g) => g.value[0] === editor.grid[0] && g.value[1] === editor.grid[1])}
          onChange={(e) => {
            const g = GRIDS[Number(e.target.value)]!;
            run((s) => S.setGrid(s, g.value));
            // 細かいグリッドでは区画が押しやすい幅になるよう自動拡大
            const minPx = 28 / (g.value[0] / g.value[1]);
            if (zoom < minPx) setZoom(Math.min(320, Math.ceil(minPx)));
          }}
          aria-label="編集グリッド"
        >
          {GRIDS.map((g, i) => (
            <option key={g.label} value={i}>
              {g.label}
            </option>
          ))}
        </select>
        <span className="lbl">拡大</span>
        <button type="button" className="tool sm" onClick={() => setZoom((z) => Math.max(24, Math.round(z / 1.25)))}>－</button>
        <button type="button" className="tool sm" onClick={() => setZoom((z) => Math.min(320, Math.round(z * 1.25)))}>＋</button>
      </div>

      <div className="toolbar toolbar-3">
        <button type="button" className="tool" onClick={() => run((s) => S.splitSelection(s))}>✂ 分割</button>
        <button type="button" className="tool" onClick={() => run((s, f) => S.mergeWithNext(s, f))}>結合</button>
        <button type="button" className="tool" onClick={() => run((s) => S.tieWithNext(s))}>タイ</button>
        <button type="button" className="tool" onClick={() => run((s) => S.fillSelectionLaneWithRests(s))}>空欄→休符</button>
        <button type="button" className="tool danger" onClick={() => run((s) => S.deleteSelection(s))}>削除</button>
        <span className="message" role="status" aria-live="polite">
          {message}
        </span>
      </div>

      <main className="main">
        <Timeline
          project={project}
          editor={editor}
          pxPerQuarter={zoom}
          onTapBlank={(laneId: Id, t: Rational) => run((s) => S.tapBlank(s, laneId, t))}
          onTapEvent={(id: Id, additive: boolean) => run((s) => S.tapEvent(s, id, additive))}
        />
      </main>

      <PitchPanel
        lanes={project.lanes}
        targetLaneId={editor.targetLaneId}
        focusPitch={selectedNote?.kind === 'note' ? selectedNote.pitch : null}
        activePitch={activePitch}
        onPitch={(p) => run((s, f) => S.inputPitch(s, p, f))}
        onAlter={(a: Alter) => run((s, f) => S.applyAlter(s, a, f))}
        onRest={() => run((s) => S.inputRest(s))}
        onOctave={(d) => run((s, f) => S.applyOctave(s, d, f))}
        onLane={(id) => run((s) => S.setTargetLane(s, id))}
        collapsed={panelCollapsed}
        onToggle={() => setPanelCollapsed((c) => !c)}
      />
    </div>
  );
}
