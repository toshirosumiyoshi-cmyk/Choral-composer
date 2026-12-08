import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createProject } from '../domain/project';
import { computeMeasures, measureAt } from '../domain/measures';
import { rat, toNumber, type Rational } from '../domain/rational';
import type { Pitch } from '../domain/pitch';
import { keyNameJa } from '../domain/keys';
import type { Id, KeySignature, Project, WrittenDuration } from '../domain/types';
import { canRedo, canUndo } from '../commands/history';
import * as S from '../editor/session';
import { playPitches } from '../playback/audition';
import { Player } from '../playback/player';
import { loadCurrent, saveCurrent, saveSnapshot } from '../storage/autosave';
import { deserializeProject, serializeProject } from '../storage/json';
import { ExportError, exportMusicXml } from '../musicxml/export';
import { Timeline } from './Timeline';
import { PitchPanel } from './PitchPanel';
import { ChordPanel } from './ChordPanel';
import { TextDialog } from './TextDialog';
import { LyricPanel } from './LyricPanel';
import { SymbolBar } from './SymbolBar';
import { AiLyricsDialog } from './AiLyricsDialog';
import { StaffPreview } from './StaffPreview';
import { isPrimaryLane } from '../commands/lanes';
import { mapKey } from './keyboard';
import { writtenToRational } from '../domain/durations';
import type { Meter } from '../domain/types';

const METERS: Meter[] = [
  { beats: 2, beatType: 4 },
  { beats: 3, beatType: 4 },
  { beats: 4, beatType: 4 },
  { beats: 5, beatType: 4 },
  { beats: 2, beatType: 2 },
  { beats: 3, beatType: 2 },
  { beats: 3, beatType: 8 },
  { beats: 6, beatType: 8 },
  { beats: 9, beatType: 8 },
  { beats: 12, beatType: 8 },
];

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
/** 調の選択肢（♭7〜♯7 × 長/短）。 */
const KEYS: KeySignature[] = [];
for (const mode of ['major', 'minor'] as const) for (let f = -7; f <= 7; f++) KEYS.push({ fifths: f, mode });

function download(name: string, text: string, type: string) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function App() {
  const [session, setSession] = useState<S.Session>(() => S.createSession(createProject({ piano: true })));
  const [message, setMessage] = useState('空欄をタップして、下の鍵盤で音を入力します');
  const [zoom, setZoom] = useState(64);
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [rangeMode, setRangeMode] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [playQ, setPlayQ] = useState<number | null>(null);
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [muted, setMuted] = useState<Set<Id>>(new Set());
  const [solo, setSolo] = useState<Set<Id>>(new Set());
  const [textOpen, setTextOpen] = useState(false);
  const [symOpen, setSymOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [staffOpen, setStaffOpen] = useState(false);
  const ref = useRef(session);
  ref.current = session;
  const fileInput = useRef<HTMLInputElement>(null);
  const player = useMemo(() => new Player(), []);
  useEffect(() => {
    player.onPosition(setPlayQ);
    return () => player.stop();
  }, [player]);

  const project = session.history.present;
  const editor = session.editor;

  /** すべての操作はここを通す：確認→force 再実行、メッセージ、試聴。 */
  const run = useCallback((action: Action): boolean => {
    const before = ref.current;
    let r = action(before, false);
    if (r.confirm) {
      if (!window.confirm(r.confirm)) return false;
      r = action(ref.current, true);
    }
    ref.current = r.session;
    setSession(r.session);
    setMessage(r.message ?? '');
    if (r.sound && r.session.editor.audition) playPitches(r.sound);
    return r.session.history !== before.history;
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

  // ---------------------------------------------------------------- 再生
  const togglePlay = useCallback(() => {
    if (player.isPlaying) {
      player.stop();
      return;
    }
    const s = ref.current;
    const p = s.history.present;
    const range = s.editor.range;
    const sel = s.editor.selection.map((id) => p.events[id]).filter(Boolean);
    let fromQ = 0;
    let toQ: number | undefined;
    if (range) {
      fromQ = toNumber(range.start);
      toQ = toNumber(range.end);
    } else if (sel.length > 0) fromQ = Math.min(...sel.map((e) => toNumber(e!.onset)));
    else if (s.editor.cursor) fromQ = toNumber(s.editor.cursor.time);
    player.play({ project: p, fromQ, ...(toQ !== undefined ? { toQ } : {}), loop: loop && toQ !== undefined, speed, mix: { muted, solo } });
    if (loop && toQ === undefined) setMessage('ループは範囲選択中のみ有効です');
  }, [player, loop, speed, muted, solo]);

  // ---------------------------------------------------------------- MusicXML
  const exportXml = () => {
    let fill = false;
    try {
      exportMusicXml(project, { fillBlanks: false });
    } catch (e) {
      if (!(e instanceof ExportError)) throw e;
      const blanks = e.problems.filter((x) => x.code === 'blank');
      const others = e.problems.filter((x) => x.code !== 'blank');
      if (others.length > 0) {
        setMessage(`出力できません：${others[0]!.message}`);
        window.alert(others.map((x) => x.message).join('\n'));
        return;
      }
      if (!window.confirm(`空欄が${blanks.length}箇所あります（例：${blanks[0]!.message}）。休符として出力しますか？`)) return;
      fill = true;
    }
    try {
      const r = exportMusicXml(project, { fillBlanks: fill });
      download(`${project.metadata.title || 'score'}.musicxml`, r.xml, 'application/vnd.recordare.musicxml+xml');
      setMessage(`MusicXML を書き出しました${r.filledBlanks ? `（空欄${r.filledBlanks}箇所を休符で補完）` : ''}${r.warnings.length ? ` / ${r.warnings.join(' / ')}` : ''}`);
    } catch (e) {
      setMessage(`出力できません：${(e as Error).message}`);
    }
  };

  // 物理キーボード
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = mapKey(e);
      if (!a) return;
      // 歌詞モードでは音名キーで音高を書き換えない
      if (ref.current.editor.mode === 'lyric' && ['degree', 'derived', 'octave', 'rest'].includes(a.kind)) return;
      e.preventDefault();
      switch (a.kind) {
        case 'degree':
          return run((s, f) => S.inputDegree(s, a.degree, 0, f));
        case 'derived':
          return run((s, f) => S.inputDerived(s, a.gap, a.lower, f));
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
        case 'copy':
          return run((s) => S.copySelection(s));
        case 'cut':
          return run((s) => S.cutSelection(s));
        case 'paste':
          return run((s, f) => S.paste(s, f));
        case 'play':
          return togglePlay();
        case 'escape':
          return run((s) => S.clearSelection(s));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [run, togglePlay]);

  const selectedNote = editor.selection.length === 1 ? project.events[editor.selection[0]!] : undefined;
  const lastNote = editor.lastInputId ? project.events[editor.lastInputId] : undefined;
  const activePitch: Pitch | null =
    selectedNote?.kind === 'note' ? selectedNote.pitch : lastNote?.kind === 'note' ? lastNote.pitch : null;
  const ctxTime = S.contextTime(session);
  const keySig = S.keyAt(project, ctxTime);
  const scale = S.inputScale(session, ctxTime);
  const measureHere = (() => {
    const ms = computeMeasures(project);
    return measureAt(ms, ctxTime) ?? ms[ms.length - 1]!;
  })();
  const meterHere = measureHere.meter;
  const targetLane = project.lanes.find((l) => l.id === editor.targetLaneId);
  const warnings = useMemo(() => S.harmonyWarnings(session), [session]);
  const chordPv = useMemo(() => (editor.mode === 'chord' ? S.chordPreview(session) : null), [session, editor.mode]);
  const chordGhost = (() => {
    if (!chordPv || !editor.cursor) return null;
    const cand = chordPv.candidates[Math.min(editor.chordCandidate, chordPv.candidates.length - 1)];
    if (!cand) return null;
    return {
      time: editor.cursor.time,
      duration: writtenToRational(editor.inputDuration),
      notes: chordPv.laneIds.map((laneId, i) => ({ laneId, pitch: cand.pitches[i] ?? null })),
    };
  })();

  const askTuplet = () => {
    const v = window.prompt('連符の比率を「数:基準の数」で入力（例 5:4 は 5連符、2:3 は2連符）', '5:4');
    if (!v) return;
    const m = /^\s*(\d+)\s*[:：]\s*(\d+)\s*$/.exec(v);
    if (!m) return setMessage('「5:4」の形で入力してください');
    run((s) => S.tupletAction(s, Number(m[1]), Number(m[2])));
  };
  const editHarmony = (time: Rational) => {
    const cur = project.harmonies.find((h) => h.time[0] === time[0] && h.time[1] === time[1]);
    const v = window.prompt('和声ラベル（例：Ⅴ₇、Ⅰ¹）。空にすると削除します', cur?.label ?? '');
    if (v === null) return;
    run((s) => S.setHarmonyLabelAt(s, time, v));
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
  const toggleSet = (set: Set<Id>, id: Id) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  };

  return (
    <div className="app">
      <header className="toolbar">
        <input className="title" value={project.metadata.title} onChange={(e) => setTitle(e.target.value)} aria-label="曲名" />
        <button type="button" className="tool" onClick={newProject}>新規</button>
        <button type="button" className="tool" onClick={() => {
          download(`${project.metadata.title || 'score'}.choral.json`, serializeProject(project), 'application/json');
          setMessage('JSON を書き出しました');
        }}>保存</button>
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
        <button type="button" className="tool" onClick={exportXml}>XML出力</button>
        <button type="button" className="tool" onClick={() => setTextOpen(true)}>テキスト</button>
        <button type="button" aria-pressed={staffOpen} className={`tool${staffOpen ? ' is-on' : ''}`} onClick={() => setStaffOpen((v) => !v)}>五線</button>
        <span className="sep" />
        <button type="button" className="tool" disabled={!canUndo(session.history)} onClick={() => run((s) => S.undo(s))}>↶ 戻す</button>
        <button type="button" className="tool" disabled={!canRedo(session.history)} onClick={() => run((s) => S.redo(s))}>↷ やり直す</button>
        <span className="sep" />
        <button type="button" className={`tool play${playQ !== null ? ' is-on' : ''}`} onClick={togglePlay} aria-label={playQ !== null ? '停止' : '再生'}>
          {playQ !== null ? '■ 停止' : '▶ 再生'}
        </button>
        <label className="toggle">
          <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
          ループ
        </label>
        <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="再生速度">
          {[0.5, 0.75, 1, 1.25, 1.5].map((v) => (
            <option key={v} value={v}>×{v}</option>
          ))}
        </select>
        <label className="lbl">
          ♩=
          <input
            className="num"
            type="number"
            min={20}
            max={400}
            value={project.tempo}
            onChange={(e) => run((s) => S.setProjectTempo(s, Number(e.target.value)))}
            aria-label="テンポ"
          />
        </label>
        <label className="toggle">
          <input type="checkbox" checked={editor.audition} onChange={(e) => run((s) => S.setAudition(s, e.target.checked))} />
          試聴
        </label>
      </header>

      <div className="toolbar toolbar-2">
        <div className="seg" role="radiogroup" aria-label="入力モード">
          {(
            [
              ['melody', '旋律'],
              ['satb', '四声'],
              ['chord', '和音'],
              ['lyric', '歌詞'],
            ] as const
          ).map(([m, label]) => (
            <button key={m} type="button" role="radio" aria-checked={editor.mode === m} className={`chip${editor.mode === m ? ' is-on' : ''}`} onClick={() => run((s) => S.setMode(s, m))}>
              {label}
            </button>
          ))}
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
            <option key={g.label} value={i}>{g.label}</option>
          ))}
        </select>
        <span className="lbl">拡大</span>
        <button type="button" className="tool sm" onClick={() => setZoom((z) => Math.max(24, Math.round(z / 1.25)))}>－</button>
        <button type="button" className="tool sm" onClick={() => setZoom((z) => Math.min(320, Math.round(z * 1.25)))}>＋</button>
        <span className="sep" />
        <span className="lbl">調（この小節から）</span>
        <select
          value={KEYS.findIndex((k) => k.fifths === keySig.fifths && k.mode === keySig.mode)}
          onChange={(e) => {
            const k = KEYS[Number(e.target.value)]!;
            run((s) => S.setKeyHere(s, k));
          }}
          aria-label="調"
        >
          {KEYS.map((k, i) => (
            <option key={i} value={i}>{keyNameJa(k)}</option>
          ))}
        </select>
        <span className="lbl">拍子</span>
        <select
          value={METERS.findIndex((m) => m.beats === meterHere.beats && m.beatType === meterHere.beatType)}
          onChange={(e) => {
            const m = METERS[Number(e.target.value)];
            if (m) run((s, f) => S.setMeterHere(s, m, f));
          }}
          aria-label="拍子（この小節から）"
        >
          {METERS.findIndex((m) => m.beats === meterHere.beats && m.beatType === meterHere.beatType) < 0 ? (
            <option value={-1}>{`${meterHere.beats}/${meterHere.beatType}`}</option>
          ) : null}
          {METERS.map((m, i) => (
            <option key={i} value={i}>{`${m.beats}/${m.beatType}`}</option>
          ))}
        </select>
      </div>

      <div className="toolbar toolbar-3">
        <button type="button" aria-pressed={rangeMode} className={`tool${rangeMode ? ' is-on' : ''}`} onClick={() => setRangeMode((v) => !v)}>
          ▭ 範囲選択
        </button>
        <button type="button" className="tool" onClick={() => run((s) => S.copySelection(s))}>コピー</button>
        <button type="button" className="tool" onClick={() => run((s) => S.cutSelection(s))}>切取</button>
        <button type="button" className="tool" disabled={!editor.clipboard} onClick={() => run((s, f) => S.paste(s, f))}>貼付</button>
        <span className="sep" />
        <button type="button" className="tool" onClick={() => run((s) => S.splitSelection(s))}>✂ 分割</button>
        <button type="button" className="tool" onClick={() => run((s, f) => S.mergeWithNext(s, f))}>結合</button>
        <button type="button" className="tool" onClick={() => run((s) => S.tieWithNext(s))}>タイ</button>
        <button type="button" className="tool" onClick={() => run((s) => S.toggleSlur(s))}>スラー</button>
        <button type="button" className="tool" onClick={() => run((s) => S.tupletAction(s, 3))}>3連</button>
        <button type="button" className="tool" onClick={askTuplet}>連符…</button>
        <button type="button" className="tool" onClick={() => run((s) => S.removeTupletHere(s))}>連符解除</button>
        <button type="button" className="tool" onClick={() => run((s) => S.fillSelectionLaneWithRests(s))}>空欄→休符</button>
        <button type="button" className="tool danger" onClick={() => run((s) => S.deleteSelection(s))}>削除</button>
        <span className="sep" />
        <button type="button" aria-pressed={symOpen} className={`tool${symOpen ? ' is-on' : ''}`} onClick={() => setSymOpen((v) => !v)}>記号・伴奏</button>
        <label className="toggle">
          <input type="checkbox" checked={editor.harmonyCheck} onChange={(e) => run((s) => S.setHarmonyCheck(s, e.target.checked))} />
          和声チェック{editor.harmonyCheck ? `（${warnings.length}件）` : ''}
        </label>
        <span className="message" role="status" aria-live="polite">{message}</span>
      </div>

      {symOpen ? (
        <SymbolBar
          measureNumber={measureHere.number}
          measureDef={project.measures[measureHere.number - 1] ?? {}}
          stack={editor.stack}
          stackPitches={editor.stackPitches}
          canRemoveLane={!!targetLane && !isPrimaryLane(project, targetLane)}
          targetLaneName={targetLane?.name ?? ''}
          onMark={(m) => run((s) => S.toggleMarkHere(s, m))}
          onPoint={(k, v, sc) => run((s) => S.addPointHere(s, k, v, sc))}
          onSpan={(k, v, sc) => run((s) => S.addSpanHere(s, k, v, sc))}
          onRemoveSymbols={() => run((s) => S.removeSymbolsHere(s))}
          onMeasure={(patch) => run((s) => S.setMeasureHere(s, patch))}
          onStack={(on) => run((s) => S.setStack(s, on))}
          onPlaceStack={() => run((s, f) => S.placeStack(s, f))}
          onRepeat={(full) => run((s, f) => S.repeatPreviousHere(s, full, f))}
          onPattern={(pt, u, te) => run((s, f) => S.applyPatternHere(s, pt, u, te, f))}
          onAddLane={() => run((s) => S.addLaneHere(s))}
          onRemoveLane={() => run((s, f) => S.removeLaneHere(s, f))}
          onAiLyrics={() => setAiOpen(true)}
          onMessage={setMessage}
        />
      ) : null}

      {staffOpen ? <StaffPreview project={project} onClose={() => setStaffOpen(false)} /> : null}

      <main className="main">
        <Timeline
          project={project}
          editor={editor}
          pxPerQuarter={zoom}
          rangeMode={rangeMode}
          playQ={playQ}
          muted={muted}
          solo={solo}
          onTapBlank={(laneId, t) => run((s) => S.tapBlank(s, laneId, t))}
          onTapEvent={(id, additive) => run((s) => S.tapEvent(s, id, additive))}
          onMove={(dT, dL) => run((s, f) => S.moveSelection(s, dT, dL, f))}
          onResize={(id, edge, t) => run((s) => S.resizeSelected(s, id, edge, t))}
          onSplit={(id, t) => run((s) => S.splitAt(s, id, t))}
          onSplitMiddle={() => run((s) => S.splitSelection(s))}
          onRange={(la, ta, lb, tb) => run((s) => S.setRange(s, S.rangeFrom(s, la, ta, lb, tb)))}
          onToggleMute={(id) => setMuted((m) => toggleSet(m, id))}
          onToggleSolo={(id) => setSolo((m) => toggleSet(m, id))}
          warnings={warnings}
          chordGhost={chordGhost}
          onTapHarmony={editHarmony}
        />
      </main>

      {textOpen ? (
        <TextDialog
          project={project}
          onClose={() => setTextOpen(false)}
          onImport={(p, w) => {
            run((s) => ({ ...S.importNotation(s, p), message: `テキストを読み込みました（元に戻すで戻せます）${w.length ? `／未対応 ${w.length} 件は読み込んでいません` : ''}` }));
            setTextOpen(false);
          }}
        />
      ) : null}

      {aiOpen ? (
        <AiLyricsDialog
          project={project}
          verse={editor.lyricVerse}
          onImport={(raw) => run((s, f) => S.importLyricsResult(s, raw, f))}
          onClose={() => setAiOpen(false)}
        />
      ) : null}

      {editor.mode === 'lyric' ? (
        <LyricPanel
          project={project}
          lanes={project.lanes}
          target={S.lyricTarget(session)}
          verse={editor.lyricVerse}
          preview={(t) => S.lyricPreview(ref.current, t)}
          onEnter={(t) => run((s, f) => S.enterLyric(s, t, f))}
          onStep={(d) => run((s) => S.lyricStep(s, d))}
          onClear={() => run((s) => S.clearLyrics(s))}
          onVerse={(v) => run((s) => S.setLyricVerse(s, v))}
          onLane={(id) => run((s) => S.setLyricLane(s, id))}
          measureOf={(n) => measureAt(computeMeasures(project), n.onset)?.number ?? 1}
        />
      ) : editor.mode === 'chord' && chordPv ? (
        <ChordPanel
          editor={editor}
          preview={chordPv}
          onChord={(patch) => run((s) => S.setChord(s, patch))}
          onAssign={(v, a) => run((s) => S.setChordAssign(s, v, a))}
          onCandidate={(n) => run((s) => S.setChordCandidate(s, n))}
          onPlace={() => run((s, f) => S.placeChordAtCursor(s, f))}
          onListen={() => {
            const c = chordPv.candidates[Math.min(editor.chordCandidate, chordPv.candidates.length - 1)];
            if (c) playPitches(c.pitches.filter((x): x is Pitch => !!x));
          }}
        />
      ) : (
      <PitchPanel
        lanes={project.lanes}
        targetLaneId={editor.targetLaneId}
        scale={scale}
        solfege={editor.solfege}
        minorBase={editor.minorBase}
        keySig={keySig}
        focusPitch={selectedNote?.kind === 'note' ? selectedNote.pitch : null}
        activePitch={activePitch}
        onPitch={(p) => run((s, f) => S.inputPitch(s, p, f))}
        onAccidental={(d) => run((s, f) => S.applyAccidentalButton(s, d, f))}
        onRest={() => run((s) => S.inputRest(s))}
        onOctave={(d) => run((s, f) => S.applyOctave(s, d, f))}
        onLane={(id) => run((s) => S.setTargetLane(s, id))}
        onSolfege={(v) => run((s) => S.setSolfege(s, v))}
        onMinorBase={(v) => run((s) => S.setMinorBase(s, v))}
        collapsed={panelCollapsed}
        onToggle={() => setPanelCollapsed((c) => !c)}
      />
      )}
    </div>
  );
}
