/**
 * 入力コントローラ（DOM 非依存）。UI・物理キーボードはここを呼ぶだけ。
 * 状態遷移は docs/state-transitions.md を参照。
 */
import { commit, createHistory, redo as historyRedo, undo as historyUndo, type History } from '../commands/history';
import {
  deleteEvents,
  eventAt,
  fillRests,
  insertEvent,
  replacePitch,
  setAlter,
  shiftOctave,
  splitEvent,
  mergeEvents,
  addTie,
  toRest,
  setKeyFrom,
  setTempo,
  resizeEvent,
} from '../commands/edit';
import { copyRange, eventsInRange, moveEvents, pasteClip, resizeStart, type Clip, type Range } from '../commands/range';
import type { CommandResult } from '../commands/result';
import { addSlur, removeSlursTouching, setMeterFrom } from '../commands/edit';
import { placeChord, setHarmonyLabel } from '../commands/harmony';
import { applyLyrics, planLyrics, removeLyrics, type LyricPlan } from '../commands/lyrics';
import { singableNotes, splitLyrics, type LyricUnit } from '../domain/lyrics';
import { defaultNormal, makeTuplet, removeTuplet, tupletInputDuration } from '../commands/tuplet';
import { rationalToWritten, writtenToRational } from '../domain/durations';
import { chordLabel, chordTones, DEFAULT_CHORD, leadingTonePc, type ChordTone } from '../domain/harmony';
import { checkHarmony, type HarmonyWarning } from '../domain/harmonyCheck';
import { tupletAt, tupletOf } from '../domain/tuplets';
import { DEFAULT_RANGES, voice, type VoiceAssign, type VoiceRange, type Voicing } from '../domain/voicing';
import { computeMeasures, measureAt, totalLength } from '../domain/measures';
import {
  degreeOfStep,
  isWholeStepAfter,
  movableScale,
  resolveDegree,
  type MinorBase,
  type MovableScale,
} from '../domain/keys';
import { eventEnd, getLane, laneEvents } from '../domain/project';
import { add, eq, floorTo, gt, le, lt, max, mul, rat, sub, ZERO, type Rational } from '../domain/rational';
import { formatPitch, midi as midiOf, nearestPitch, type Alter, type Pitch, type Step } from '../domain/pitch';
import { placeNotes, repeatPrevious, applyPattern, type PatternKind } from '../commands/piano';
import { addDirection, removeDirectionsIn, setMeasureFlags, toggleMark, type MeasurePatch } from '../commands/symbols';
import { addLane, isPrimaryLane, removeLane } from '../commands/lanes';
import { applyLyricsResult } from '../commands/lyricsExchange';
import type { ChordSpec, Id, KeySignature, Mark, Meter, MusicEvent, NoteEvent, Project, WrittenDuration } from '../domain/types';

export type InputMode = 'melody' | 'satb' | 'chord' | 'lyric';

export interface Cursor {
  readonly laneId: Id;
  readonly time: Rational;
}

export interface EditorState {
  readonly mode: InputMode;
  /** 音名ボタン1回で置く新規音符の長さ。 */
  readonly inputDuration: WrittenDuration;
  /** ドラッグ・切断・カーソル移動の吸着単位（四分音符=1）。 */
  readonly grid: Rational;
  /** 空欄へ新規配置する位置。選択中は null。 */
  readonly cursor: Cursor | null;
  /** 既存音符の明示選択。 */
  readonly selection: readonly Id[];
  /** 直前に入力した音（臨時記号・オクターブ補正の対象）。 */
  readonly lastInputId: Id | null;
  /** 鍵盤の対象レーン。 */
  readonly targetLaneId: Id;
  /** 四声入力の順序。 */
  readonly satbOrder: readonly Id[];
  /** 単音入力時の試聴。 */
  readonly audition: boolean;
  /** 固定ド / 移動ド（表示と今後の入力のみに影響。既存の実音は変えない）。 */
  readonly solfege: 'fixed' | 'movable';
  /** 移動ドの短調：ラ基準（平行長調のド）/ ド基準（主音＝ド）。 */
  readonly minorBase: MinorBase;
  /** 矩形の範囲選択（複数声部×時間）。selection はその中のイベント。 */
  readonly range: Range | null;
  /** アプリ内クリップボード。 */
  readonly clipboard: Clip | null;
  /** 和音入力の指定。 */
  readonly chord: ChordSpec;
  /** 和音入力の S/A/T の構成音割当。 */
  readonly chordAssign: readonly [VoiceAssign, VoiceAssign, VoiceAssign];
  /** 和音入力の配置候補の番号。 */
  readonly chordCandidate: number;
  /** 和声の任意警告を表示する。 */
  readonly harmonyCheck: boolean;
  /** 歌詞入力・表示の番（1始まり）。 */
  readonly lyricVerse: number;
  /** 重音モード（ピアノ）：音名で音を集め、「配置」で確定する。 */
  readonly stack: boolean;
  /** 重音モードで選んでいる音。 */
  readonly stackPitches: readonly Pitch[];
}

export interface Session {
  readonly history: History;
  readonly editor: EditorState;
}

export interface ActionResult {
  readonly session: Session;
  /** 状態表示に出す短いメッセージ。 */
  readonly message?: string;
  /** 確認が必要な場合の質問。UI は確認後 force=true で同じ操作を再実行する。 */
  readonly confirm?: string;
  /** 試聴する音。 */
  readonly sound?: readonly Pitch[];
}

export function createSession(project: Project): Session {
  const first = project.lanes[0]?.id ?? 'S';
  return {
    history: createHistory(project),
    editor: {
      mode: 'melody',
      inputDuration: { denominator: 4, dots: 0 },
      grid: rat(1, 4),
      cursor: { laneId: first, time: ZERO },
      selection: [],
      lastInputId: null,
      targetLaneId: first,
      satbOrder: project.lanes.filter((l) => ['S', 'A', 'T', 'B'].includes(l.id)).map((l) => l.id),
      audition: true,
      solfege: 'fixed',
      minorBase: 'la',
      range: null,
      clipboard: null,
      chord: DEFAULT_CHORD,
      chordAssign: ['auto', 'auto', 'auto'],
      chordCandidate: 0,
      harmonyCheck: false,
      lyricVerse: 1,
      stack: false,
      stackPitches: [],
    },
  };
}

// ---------------------------------------------------------------- Phase 4/5：ピアノ・声部・記号・構造

export function setStack(s: Session, on: boolean): ActionResult {
  return { session: withEditor(s, { stack: on, stackPitches: [] }), message: on ? '重音モード：音名を押して集め、「配置」で確定します（もう一度押すと外れます）' : '' };
}

/** 重音モードで集めた音を入力位置に置き、入力音価だけ進む。 */
export function placeStack(s: Session, force = false): ActionResult {
  const cur = s.editor.cursor;
  if (!cur) return { session: s, message: '入力位置をタップしてください' };
  if (s.editor.stackPitches.length === 0) return { session: s, message: '音名を押して重音の音を選んでください' };
  const duration = inputLengthAt(s, cur);
  const r = placeNotes(project(s), { laneId: cur.laneId, time: cur.time, duration, pitches: s.editor.stackPitches }, { force });
  if (!r.ok) return applyCommand(s, r);
  const out = applyCommand(s, r, { cursor: { laneId: cur.laneId, time: add(cur.time, duration) }, stackPitches: [], lastInputId: null, selection: [] });
  return { ...out, sound: s.editor.stackPitches };
}

/** 前の音・和音を複製して進む（full=true なら元の音価、false なら今の入力音価）。 */
export function repeatPreviousHere(s: Session, full: boolean, force = false): ActionResult {
  const cur = s.editor.cursor;
  if (!cur) return { session: s, message: '入力位置をタップしてください' };
  const r = repeatPrevious(project(s), cur.laneId, cur.time, full ? undefined : inputLengthAt(s, cur), { force });
  if (!r.ok) return applyCommand(s, r);
  const notes = r.ids.map((id) => r.project.events[id]).filter((e): e is NoteEvent => e?.kind === 'note');
  return { ...applyCommand(s, r, { cursor: { laneId: cur.laneId, time: add(cur.time, r.duration) }, lastInputId: null }), sound: notes.map((n) => n.pitch) };
}

/** 選択（なければ入力位置）の時間範囲。範囲選択 > 選択の端 > 入力位置の小節。 */
export function contextSpan(s: Session): { start: Rational; end: Rational; laneId: Id } {
  const p = project(s);
  if (s.editor.range) return { start: s.editor.range.start, end: s.editor.range.end, laneId: s.editor.targetLaneId };
  const sel = s.editor.selection.map((id) => p.events[id]).filter((e): e is MusicEvent => !!e);
  if (sel.length > 0) {
    let a = sel[0]!.onset;
    let b = eventEnd(sel[0]!);
    for (const e of sel) {
      if (lt(e.onset, a)) a = e.onset;
      if (gt(eventEnd(e), b)) b = eventEnd(e);
    }
    return { start: a, end: b, laneId: sel[0]!.laneId };
  }
  const ms = computeMeasures(p);
  const t = s.editor.cursor?.time ?? ZERO;
  const m = measureAt(ms, t) ?? ms[ms.length - 1]!;
  return { start: s.editor.cursor ? t : m.start, end: add(m.start, m.length), laneId: s.editor.cursor?.laneId ?? s.editor.targetLaneId };
}

export function toggleMarkHere(s: Session, mark: Mark): ActionResult {
  return applyCommand(s, toggleMark(project(s), s.editor.selection, mark));
}

/** 強弱・文字・セーニョ・コーダを選択の先頭（または入力位置）に置く。scope=lane はその声部だけ。 */
export function addPointHere(s: Session, kind: 'dynamic' | 'words' | 'segno' | 'coda', value: string, scope: 'all' | 'lane'): ActionResult {
  const span = contextSpan(s);
  const r = addDirection(project(s), { time: span.start, target: scope === 'all' ? 'all' : span.laneId, kind, value });
  return applyCommand(s, r);
}

/** 松葉（cresc./dim.）・ペダルを範囲（範囲選択・選択した音の範囲）に置く。 */
export function addSpanHere(s: Session, kind: 'wedge' | 'pedal', value: string, scope: 'all' | 'lane'): ActionResult {
  if (!s.editor.range && s.editor.selection.length === 0) return { session: s, message: '範囲選択するか、音を選んでください' };
  const span = contextSpan(s);
  const p = project(s);
  let target: Id | 'all' = scope === 'all' ? 'all' : span.laneId;
  if (kind === 'pedal') {
    const lane = p.lanes.find((l) => l.id === span.laneId);
    const part = p.parts.find((x) => x.id === lane?.partId);
    target = part?.kind === 'piano' ? span.laneId : (p.lanes.find((l) => l.id === 'PL')?.id ?? 'all');
  }
  return applyCommand(s, addDirection(p, { time: span.start, end: span.end, target, kind, value }));
}

export function removeSymbolsHere(s: Session): ActionResult {
  const span = contextSpan(s);
  return applyCommand(s, removeDirectionsIn(project(s), span.start, span.end));
}

/** 入力位置（選択）の小節の構造を変える。 */
export function setMeasureHere(s: Session, patch: MeasurePatch): ActionResult {
  const ms = computeMeasures(project(s));
  const m = measureAt(ms, contextTime(s)) ?? ms[ms.length - 1]!;
  const r = setMeasureFlags(project(s), m.number, patch);
  const out = applyCommand(s, r);
  return r.ok && !out.message ? { ...out, message: `第${m.number}小節を変更しました` } : out;
}

/** 対象声部に声部（divisi・独立 voice）を足す。 */
export function addLaneHere(s: Session): ActionResult {
  const r = addLane(project(s), s.editor.targetLaneId);
  return applyCommand(s, r, r.ok ? { targetLaneId: r.laneId, cursor: s.editor.cursor ? { laneId: r.laneId, time: s.editor.cursor.time } : null } : {});
}

export function removeLaneHere(s: Session, force = false): ActionResult {
  const p = project(s);
  const lane = p.lanes.find((l) => l.id === s.editor.targetLaneId);
  if (!lane) return { session: s };
  if (isPrimaryLane(p, lane)) return { session: s, message: `${lane.name} は基本の声部なので削除できません（追加した声部を選んでください）` };
  const primary = p.lanes.find((l) => l.partId === lane.partId && l.staff === lane.staff && isPrimaryLane(p, l))!;
  const r = removeLane(p, lane.id, { force });
  return applyCommand(s, r, r.ok ? { targetLaneId: primary.id, selection: [], cursor: s.editor.cursor ? { laneId: primary.id, time: s.editor.cursor.time } : null } : {});
}

/** 伴奏パターン：範囲（範囲選択／選択／入力位置の小節）に置く。toEnd=true なら入力位置の小節から曲末まで。 */
export function applyPatternHere(s: Session, pattern: PatternKind, unit: Rational, toEnd: boolean, force = false): ActionResult {
  const p = project(s);
  let { start, end } = contextSpan(s);
  if (toEnd) {
    const ms = computeMeasures(p);
    const m = measureAt(ms, start) ?? ms[0]!;
    start = m.start;
    end = totalLength(ms);
  } else if (!s.editor.range && s.editor.selection.length === 0) {
    const ms = computeMeasures(p);
    const m = measureAt(ms, start) ?? ms[0]!;
    start = m.start;
  }
  return applyCommand(s, applyPattern(p, { start, end, pattern, unit }, { force }));
}

/** AI の歌詞結果 JSON を取り込む。 */
export function importLyricsResult(s: Session, raw: unknown, force = false): ActionResult {
  const r = applyLyricsResult(project(s), raw, { force });
  if (!r.ok && 'errors' in r) return { session: s, message: `取り込めません：${r.errors.slice(0, 3).join(' / ')}${r.errors.length > 3 ? ` ほか${r.errors.length - 3}件` : ''}` };
  return applyCommand(s, r as CommandResult);
}

// ---------------------------------------------------------------- Phase 4：歌詞

/** 歌詞入力の対象音（選択の先頭の音符）。 */
export function lyricTarget(s: Session): NoteEvent | null {
  const p = project(s);
  const e = s.editor.selection[0] ? p.events[s.editor.selection[0]] : undefined;
  return e?.kind === 'note' ? e : null;
}

/** 歌詞の見通し（一括入力のプレビュー）。 */
export function lyricPreview(s: Session, text: string): LyricPlan | string {
  const note = lyricTarget(s);
  if (!note) return '歌詞を始める音をタップしてください';
  let units: LyricUnit[];
  try {
    units = splitLyrics(text);
  } catch (e) {
    return (e as Error).message;
  }
  return planLyrics(project(s), { laneId: note.laneId, verse: s.editor.lyricVerse, startNoteId: note.id }, units);
}

/**
 * 選択した音から歌詞を流し込み、次の発音を選択する。
 * 1音節なら個別入力、複数なら一括入力。空文字はその音の歌詞を外す。
 */
export function enterLyric(s: Session, text: string, force = false): ActionResult {
  const note = lyricTarget(s);
  if (!note) return { session: s, message: '歌詞を付ける音をタップしてください' };
  const p = project(s);
  const verse = s.editor.lyricVerse;
  let units: LyricUnit[];
  try {
    units = splitLyrics(text);
  } catch (e) {
    return { session: s, message: (e as Error).message };
  }
  if (units.length === 0) {
    const r = removeLyrics(p, [note.id], verse);
    return r.ok ? applyCommand(s, r) : { session: s, message: r.error.message };
  }
  const r = applyLyrics(p, { laneId: note.laneId, verse, startNoteId: note.id }, units, { force });
  if (!r.ok) return applyCommand(s, r);
  const last = r.plan.placed[r.plan.placed.length - 1]!.noteId;
  const nextId = r.plan.nextNoteId ?? last;
  const out = applyCommand(s, r, { selection: [nextId], cursor: null, lastInputId: null });
  const next = r.project.events[nextId];
  const placed = r.plan.placed.length;
  const msg = placed > 1 ? `${placed}音に歌詞を割り当てました` : '';
  return {
    ...out,
    message: [msg, out.message].filter(Boolean).join(' / ') || (r.plan.nextNoteId ? '' : '最後の音まで入りました'),
    ...(next?.kind === 'note' && r.plan.nextNoteId ? { sound: [next.pitch] } : {}),
  };
}

/** 歌詞入力で前後の発音へ移る（休符・タイの継続音は飛ばす）。 */
export function lyricStep(s: Session, dir: 1 | -1): ActionResult {
  const p = project(s);
  const cur = lyricTarget(s);
  const laneId = cur?.laneId ?? s.editor.targetLaneId;
  const notes = singableNotes(p, laneId);
  if (notes.length === 0) return { session: s, message: 'この声部には音がありません' };
  const i = cur ? notes.findIndex((n) => n.id === cur.id) : -1;
  let n;
  if (i >= 0) n = notes[Math.min(notes.length - 1, Math.max(0, i + dir))]!;
  else if (cur && dir > 0) n = notes.find((x) => lt(cur.onset, x.onset)) ?? notes[notes.length - 1]!;
  else if (cur) n = [...notes].reverse().find((x) => lt(x.onset, cur.onset)) ?? notes[0]!;
  else n = notes[0]!;
  return { session: withEditor(s, { selection: [n.id], cursor: null, lastInputId: null, targetLaneId: laneId }), sound: [n.pitch] };
}

/** 選択した音（範囲選択も可）の歌詞（今の番）を外す。 */
export function clearLyrics(s: Session): ActionResult {
  if (s.editor.selection.length === 0) return { session: s, message: '歌詞を外す音を選んでください' };
  const r = removeLyrics(project(s), s.editor.selection, s.editor.lyricVerse);
  return r.ok ? applyCommand(s, r) : { session: s, message: r.error.message };
}

/** 歌詞入力の声部を切り替え、今の時刻以降の最初の発音を選ぶ。 */
export function setLyricLane(s: Session, laneId: Id): ActionResult {
  const time = lyricTarget(s)?.onset ?? s.editor.cursor?.time ?? ZERO;
  const t = withEditor(s, { selection: [], cursor: { laneId, time }, targetLaneId: laneId, lastInputId: null });
  const out = selectFirstSingable(t);
  return out === t ? { session: s, message: 'この声部には音がありません' } : { session: out };
}

export function setLyricVerse(s: Session, verse: number): ActionResult {
  if (!Number.isInteger(verse) || verse < 1 || verse > 20) return { session: s };
  return { session: withEditor(s, { lyricVerse: verse }), message: `${verse}番の歌詞を表示・入力します` };
}

/** 歌詞モードに入ったとき：選択がなければ入力位置以降の最初の発音を選ぶ。 */
function selectFirstSingable(s: Session): Session {
  if (lyricTarget(s)) return s;
  const p = project(s);
  const time = s.editor.cursor?.time ?? ZERO;
  const lanes = [s.editor.cursor?.laneId ?? s.editor.targetLaneId, ...p.lanes.map((l) => l.id)];
  for (const laneId of lanes) {
    if (!p.lanes.find((l) => l.id === laneId)?.lyrics) continue;
    const notes = singableNotes(p, laneId);
    const n = notes.find((x) => !lt(x.onset, time)) ?? notes[notes.length - 1];
    if (n) return withEditor(s, { selection: [n.id], cursor: null, lastInputId: null, targetLaneId: laneId });
  }
  return s;
}

// ---------------------------------------------------------------- Phase 3：連符・拍子・スラー・和音・テキスト

/** 連符：選択した1音（重音）を a 連符に分ける。カーソルなら入力音価の長さの空の連符枠を作る。 */
export function tupletAction(s: Session, actual: number, normalOverride?: number): ActionResult {
  const p = project(s);
  const sel = s.editor.selection.map((id) => p.events[id]).filter((e): e is MusicEvent => !!e);
  let laneId: Id;
  let onset: Rational;
  let duration: Rational;
  if (sel.length > 0) {
    const head = sel[0]!;
    if (!sel.every((e) => e.laneId === head.laneId && eq(e.onset, head.onset) && eq(e.duration, head.duration)))
      return { session: s, message: '連符にする音（または重音）を1つ選んでください' };
    ({ laneId, onset, duration } = head);
  } else if (s.editor.cursor) {
    laneId = s.editor.cursor.laneId;
    onset = s.editor.cursor.time;
    duration = writtenToRational(s.editor.inputDuration);
  } else return { session: s, message: '連符にする音を選ぶか、空欄をタップしてください' };
  const w = rationalToWritten(duration);
  const normal = normalOverride ?? defaultNormal(actual, w?.dots === 1);
  const r = makeTuplet(p, { laneId, onset, duration, actual, normal });
  if (!r.ok) return { session: s, message: r.error.message };
  const label = `${actual}:${normal}`;
  if (r.ids.length > 0) return { ...applyCommand(s, r, { selection: [r.ids[0]!], cursor: null, lastInputId: null }), message: `${label} の連符にしました。音を選んで音名で上書きできます` };
  return { ...applyCommand(s, r, { cursor: { laneId, time: onset }, selection: [], lastInputId: null }), message: `${label} の連符の枠を作りました。続けて音名を入力してください` };
}

/** 選択音（またはカーソル位置）の連符を解除。 */
export function removeTupletHere(s: Session): ActionResult {
  const p = project(s);
  const sel = s.editor.selection[0] ? p.events[s.editor.selection[0]] : undefined;
  const t = sel ? tupletOf(p, sel) : s.editor.cursor ? tupletAt(p, s.editor.cursor.laneId, s.editor.cursor.time) : undefined;
  if (!t) return { session: s, message: '連符の音を選んでください' };
  const r = removeTuplet(p, t.id);
  if (!r.ok) return { session: s, message: r.error.message };
  return applyCommand(s, r, { selection: r.ids, cursor: null });
}

/** 入力位置を含む小節から拍子を変える。 */
export function setMeterHere(s: Session, meter: Meter, force = false): ActionResult {
  const p = project(s);
  const ms = computeMeasures(p);
  const m = measureAt(ms, contextTime(s)) ?? ms[ms.length - 1]!;
  const r = setMeterFrom(p, m.number, meter, { force });
  const out = applyCommand(s, r);
  if (!r.ok || out.confirm) return out;
  return { ...out, message: `第${m.number}小節から ${meter.beats}/${meter.beatType} にしました${r.crossing ? `（${r.crossing}個の音が小節線をまたぎます。タイで出力）` : ''}` };
}

/** スラー：選択（範囲）の同じ声部の最初〜最後の音に付ける。すでに同じスラーがあれば外す。 */
export function toggleSlur(s: Session): ActionResult {
  const p = project(s);
  const notes = s.editor.selection
    .map((id) => p.events[id])
    .filter((e): e is NoteEvent => e?.kind === 'note')
    .sort((a, b) => (lt(a.onset, b.onset) ? -1 : gt(a.onset, b.onset) ? 1 : 0));
  if (notes.length === 0) return { session: s, message: 'スラーを付ける音を範囲選択してください' };
  const lanes = new Set(notes.map((n) => n.laneId));
  const first = notes[0]!;
  const last = notes[notes.length - 1]!;
  const exact = p.slurs.find((x) => x.start === first.id && x.end === last.id);
  if (exact || notes.length === 1 || lanes.size > 1) {
    const r = removeSlursTouching(p, notes.map((n) => n.id));
    if (r.ok) return applyCommand(s, r);
    if (lanes.size > 1) return { session: s, message: 'スラーは1つの声部の音を選んで付けます' };
    return { session: s, message: 'スラーには2つ以上の音を選んでください（範囲選択）' };
  }
  return applyCommand(s, addSlur(p, first.id, last.id));
}

export function setChord(s: Session, patch: Partial<ChordSpec>): ActionResult {
  const chord = { ...s.editor.chord, ...patch };
  if (!chord.seventh && chord.inversion > 2) (chord as { inversion: number }).inversion = 0;
  return { session: withEditor(s, { chord, chordCandidate: 0 }) };
}

export function setChordAssign(s: Session, voiceIndex: 0 | 1 | 2, a: VoiceAssign): ActionResult {
  const next = [...s.editor.chordAssign] as [VoiceAssign, VoiceAssign, VoiceAssign];
  next[voiceIndex] = a;
  return { session: withEditor(s, { chordAssign: next, chordCandidate: 0 }) };
}

export function setChordCandidate(s: Session, n: number): ActionResult {
  return { session: withEditor(s, { chordCandidate: Math.max(0, n) }) };
}

export function setHarmonyCheck(s: Session, on: boolean): ActionResult {
  return { session: withEditor(s, { harmonyCheck: on }) };
}

export interface ChordPreview {
  readonly time: Rational | null;
  readonly key: KeySignature;
  readonly tones: readonly ChordTone[] | null;
  readonly label: string;
  readonly candidates: readonly Voicing[];
  readonly laneIds: readonly Id[];
}

function previousPitch(p: Project, laneId: Id, t: Rational): Pitch | null {
  const prev = laneEvents(p, laneId)
    .filter((e) => le(eventEnd(e), t))
    .pop();
  return prev?.kind === 'note' && eq(eventEnd(prev), t) ? prev.pitch : prev?.kind === 'note' ? prev.pitch : null;
}

/** 和音入力のプレビュー（カーソル位置の調・直前の音から候補を作る）。 */
export function chordPreview(s: Session): ChordPreview {
  const p = project(s);
  const time = s.editor.cursor?.time ?? null;
  const key = keyAt(p, time ?? ZERO);
  const laneIds = s.editor.satbOrder.slice(0, 4);
  const tones = chordTones(key, s.editor.chord);
  const label = chordLabel(s.editor.chord);
  if (!tones || laneIds.length < 4) return { time, key, tones, label, candidates: [], laneIds };
  const names = ['S', 'A', 'T', 'B'] as const;
  const ranges = laneIds.map((id, i) => p.lanes.find((l) => l.id === id)?.range ?? DEFAULT_RANGES[names[i]!]) as [VoiceRange, VoiceRange, VoiceRange, VoiceRange];
  const t = time ?? ZERO;
  const previous = laneIds.map((id) => previousPitch(p, id, t)) as [Pitch | null, Pitch | null, Pitch | null, Pitch | null];
  const bassMember = Math.min(s.editor.chord.inversion, tones.length - 1);
  const candidates = voice({ tones, bassMember, ranges, previous, assign: s.editor.chordAssign, leadingPc: leadingTonePc(key) });
  return { time, key, tones, label, candidates, laneIds };
}

/** 和音を四声に配置して、入力音価だけ前進。ラベルも付ける。 */
export function placeChordAtCursor(s: Session, force = false): ActionResult {
  const cur = s.editor.cursor;
  if (!cur) return { session: s, message: '和音を置く位置（空欄）をタップしてください' };
  const pv = chordPreview(s);
  if (!pv.tones) return { session: s, message: 'この和音は綴れません（臨時記号が ±2 を超えます）' };
  const v = pv.candidates[Math.min(s.editor.chordCandidate, pv.candidates.length - 1)];
  if (!v) return { session: s, message: '声域内に配置できる候補がありません（割当や転回形を変えてください）' };
  const duration = writtenToRational(s.editor.inputDuration);
  const r = placeChord(
    project(s),
    { time: cur.time, duration, laneIds: pv.laneIds, pitches: v.pitches, label: { text: pv.label, chord: s.editor.chord } },
    { replace: force },
  );
  const out = applyCommand(s, r, { cursor: { laneId: cur.laneId, time: add(cur.time, duration) }, chordCandidate: 0, lastInputId: null });
  if (out.confirm || !r.ok) return out;
  return { ...out, sound: v.pitches.filter((x): x is Pitch => !!x) };
}

/** 指定時刻の和声ラベルを手入力（空文字で削除）。手入力のラベルは構造化情報を持たない。 */
export function setHarmonyLabelAt(s: Session, time: Rational, text: string): ActionResult {
  const r = applyCommand(s, setHarmonyLabel(project(s), time, text));
  return r.message || r.confirm ? r : { ...r, message: text.trim() ? `和声ラベル「${text.trim()}」を付けました（音は変わりません）` : '和声ラベルを外しました' };
}

export function harmonyWarnings(s: Session): HarmonyWarning[] {
  if (!s.editor.harmonyCheck) return [];
  return checkHarmony(project(s), s.editor.satbOrder.slice(0, 4));
}

/** テキスト記法を読み込んで曲を置き換える（Undo で戻せる）。 */
export function importNotation(s: Session, p: Project): ActionResult {
  const fresh = createSession(p).editor;
  return {
    session: { history: commit(s.history, p), editor: { ...fresh, inputDuration: s.editor.inputDuration, grid: s.editor.grid, solfege: s.editor.solfege, minorBase: s.editor.minorBase, harmonyCheck: s.editor.harmonyCheck } },
  };
}

// ---------------------------------------------------------------- 範囲選択・移動・伸縮・クリップボード

/** 2点（レーン・時刻）から範囲を作る。時刻はグリッドに吸着（終端は切り上げ）。 */
export function rangeFrom(s: Session, laneA: Id, tA: Rational, laneB: Id, tB: Rational): Range {
  const order = project(s).lanes.map((l) => l.id);
  const [i, j] = [order.indexOf(laneA), order.indexOf(laneB)].sort((a, b) => a - b) as [number, number];
  const g = s.editor.grid;
  const lo = lt(tA, tB) ? tA : tB;
  const hi = lt(tA, tB) ? tB : tA;
  const start = floorTo(lo, g);
  const fl = floorTo(hi, g);
  let end = eq(fl, hi) ? hi : add(fl, g); // 終端は切り上げ
  if (le(end, start)) end = add(start, g);
  return { laneIds: order.slice(i, j + 1), start, end };
}

export function setRange(s: Session, range: Range | null): ActionResult {
  if (!range) return { session: withEditor(s, { range: null, selection: [] }) };
  const ids = eventsInRange(project(s), range).map((e) => e.id);
  return {
    session: withEditor(s, { range, selection: ids, cursor: null, lastInputId: null, targetLaneId: range.laneIds[0] ?? s.editor.targetLaneId }),
    message: `${range.laneIds.length}声部・${ids.length}個を選択`,
  };
}

/** 現在の選択を覆う範囲（明示の範囲がなければ選択音から作る）。 */
function selectionRange(s: Session): Range | null {
  if (s.editor.range) return s.editor.range;
  const p = project(s);
  const evs = s.editor.selection.map((id) => p.events[id]).filter((e): e is MusicEvent => !!e);
  if (evs.length === 0) return null;
  const order = p.lanes.map((l) => l.id);
  const idx = evs.map((e) => order.indexOf(e.laneId));
  const start = evs.reduce((m, e) => (lt(e.onset, m) ? e.onset : m), evs[0]!.onset);
  const end = evs.reduce((m, e) => (gt(eventEnd(e), m) ? eventEnd(e) : m), eventEnd(evs[0]!));
  return { laneIds: order.slice(Math.min(...idx), Math.max(...idx) + 1), start, end };
}

/** 選択の移動（ドラッグ確定時に1回だけ呼ぶ＝1トランザクション）。 */
export function moveSelection(s: Session, deltaT: Rational, laneDelta: number, force = false): ActionResult {
  const ids = [...s.editor.selection];
  if (ids.length === 0) return { session: s, message: '移動する音を選んでください' };
  const r = moveEvents(project(s), ids, deltaT, laneDelta, { replace: force });
  if (!r.ok) {
    if (r.error.code === 'collision') return { session: s, confirm: `${r.error.message}。置き換えますか？` };
    return { session: s, message: r.error.message };
  }
  const order = project(s).lanes.map((l) => l.id);
  const range = s.editor.range
    ? {
        laneIds: s.editor.range.laneIds.map((l) => order[order.indexOf(l) + laneDelta]!).filter(Boolean),
        start: add(s.editor.range.start, deltaT),
        end: add(s.editor.range.end, deltaT),
      }
    : null;
  const first = r.project.events[ids[0]!];
  return applyCommand(s, r, { range, ...(first ? { targetLaneId: first.laneId } : {}) });
}

/** ハンドルによる伸縮。edge='end' は終端、'start' は開始位置（終端固定）。 */
export function resizeSelected(s: Session, id: Id, edge: 'start' | 'end', time: Rational): ActionResult {
  const p = project(s);
  const e = p.events[id];
  if (!e) return { session: s };
  if (edge === 'end') {
    const d = sub(time, e.onset);
    if (!gt(d, ZERO)) return { session: s, message: '長さが0以下になります' };
    return applyCommand(s, resizeEvent(p, id, d));
  }
  return applyCommand(s, resizeStart(p, id, time));
}

/** ハサミ：指定時刻で分割。 */
export function splitAt(s: Session, id: Id, time: Rational): ActionResult {
  const r = splitEvent(project(s), id, time);
  return r.ok ? applyCommand(s, r, { selection: [r.firstId], range: null }) : { session: s, message: r.error.message };
}

export function copySelection(s: Session): ActionResult {
  const r = selectionRange(s);
  if (!r) return { session: s, message: 'コピーする範囲・音を選んでください' };
  const clip = copyRange(project(s), r);
  return {
    session: withEditor(s, { clipboard: clip }),
    message: `${clip.events.length}個をコピー${clip.cut > 0 ? `（範囲外とのタイ・スラー${clip.cut}個は切断）` : ''}`,
  };
}

export function cutSelection(s: Session): ActionResult {
  const c = copySelection(s);
  if (!c.session.editor.clipboard || c.session === s) return c;
  const d = deleteSelection(c.session);
  return { ...d, message: c.message?.replace('コピー', '切り取り') };
}

/** 貼付：カーソル位置に左上を合わせる。カーソルがなければ選択範囲の直後（連続貼付で並べられる）。 */
export function paste(s: Session, force = false): ActionResult {
  const clip = s.editor.clipboard;
  if (!clip) return { session: s, message: 'クリップボードが空です' };
  const range = selectionRange(s);
  const at = s.editor.cursor ?? (range ? { laneId: range.laneIds[0]!, time: range.end } : null);
  if (!at) return { session: s, message: '貼り付ける位置（空欄）をタップしてください' };
  const r = pasteClip(project(s), clip, at.laneId, at.time, { replace: force });
  if (!r.ok) {
    if (r.error.code === 'collision') return { session: s, confirm: `${r.error.message}。置き換えますか？` };
    return { session: s, message: r.error.message };
  }
  const order = project(s).lanes.map((l) => l.id);
  const top = order.indexOf(at.laneId);
  return applyCommand(s, r, {
    selection: r.ids,
    range: { laneIds: order.slice(top, top + clip.laneCount), start: at.time, end: add(at.time, clip.length) },
    cursor: null,
    lastInputId: null,
  });
}

// ---------------------------------------------------------------- 調・移動ド

/** 固定ドはハ長調の「移動ド」と同じ扱いにできる（alter は絶対値）。 */
export const FIXED_SCALE: MovableScale = { tonicStep: 'C', tonicAlter: 0, offsets: [0, 0, 0, 0, 0, 0, 0], majorFifths: 0 };

/** 入力の基準時刻（選択音 > カーソル > 0）。 */
export function contextTime(s: Session): Rational {
  const p = project(s);
  const sel = s.editor.selection[0] ? p.events[s.editor.selection[0]] : undefined;
  return sel?.onset ?? s.editor.cursor?.time ?? ZERO;
}

export function keyAt(p: Project, t: Rational): KeySignature {
  const ms = computeMeasures(p);
  return (measureAt(ms, t) ?? ms[ms.length - 1]!).key;
}

/** 鍵盤・物理キーの音階（固定ドならハ長調）。 */
export function inputScale(s: Session, t: Rational = contextTime(s)): MovableScale {
  if (s.editor.solfege === 'fixed') return FIXED_SCALE;
  return movableScale(keyAt(project(s), t), s.editor.minorBase);
}

/**
 * 物理キーボード：階名（0..6）＋補正。固定ドではハ長調として解決される。
 * 最寄りの音高規則はそのまま。
 */
export function inputDegree(s: Session, degree: number, delta: number, force = false): ActionResult {
  const r = resolveDegree(inputScale(s), degree, delta);
  if (!r) return { session: s, message: 'その音は臨時記号の範囲（±2）を超えます' };
  return inputPitchClass(s, r.step, r.alter, force);
}

/** 物理キーボードの派生音キー：階名 gap と gap+1 の間（全音のときだけ有効）。 */
export function inputDerived(s: Session, gap: number, lower: boolean, force = false): ActionResult {
  const scale = inputScale(s);
  if (!isWholeStepAfter(scale, gap)) return { session: s, message: 'その位置に派生音はありません（半音の間）' };
  return lower ? inputDegree(s, gap + 1, -1, force) : inputDegree(s, gap, 1, force);
}

/** 入力位置を含む小節から調を変える（既存の実音は変えない）。 */
export function setKeyHere(s: Session, key: KeySignature): ActionResult {
  const p = project(s);
  const ms = computeMeasures(p);
  const m = measureAt(ms, contextTime(s)) ?? ms[ms.length - 1]!;
  const r = applyCommand(s, setKeyFrom(p, m.number, key));
  return r.message || r.confirm ? r : { ...r, message: `第${m.number}小節から調を変更しました（入力済みの音は変わりません）` };
}

export function setProjectTempo(s: Session, bpm: number): ActionResult {
  return applyCommand(s, setTempo(project(s), bpm));
}

export function setSolfege(s: Session, solfege: 'fixed' | 'movable'): ActionResult {
  return { session: withEditor(s, { solfege }) };
}
export function setMinorBase(s: Session, minorBase: MinorBase): ActionResult {
  return { session: withEditor(s, { minorBase }) };
}

const project = (s: Session) => s.history.present;

/** 選択を変える操作は、明示しない限り範囲選択を解除する。 */
function patchEditor(e: EditorState, patch: Partial<EditorState>): EditorState {
  const range = 'range' in patch ? (patch.range ?? null) : 'selection' in patch ? null : e.range;
  return { ...e, ...patch, range };
}

function withEditor(s: Session, patch: Partial<EditorState>): Session {
  return { ...s, editor: patchEditor(s.editor, patch) };
}

function applyCommand(s: Session, r: CommandResult, editorPatch: Partial<EditorState> = {}): ActionResult {
  if (!r.ok) {
    return r.error.needsConfirmation ? { session: s, confirm: r.error.message } : { session: s, message: r.error.message };
  }
  const next: Session = { history: commit(s.history, r.project), editor: patchEditor(s.editor, editorPatch) };
  return { session: next, ...(r.notes?.length ? { message: r.notes.join(' / ') } : {}) };
}

/** 編集対象：明示選択 > 直前入力音。 */
export function pitchTargets(s: Session): Id[] {
  const p = project(s);
  if (s.editor.selection.length > 0) return s.editor.selection.filter((id) => p.events[id]);
  if (s.editor.lastInputId && p.events[s.editor.lastInputId]) return [s.editor.lastInputId];
  return [];
}

/** 四声入力：次の声部（最後なら時間を進めて先頭へ）。 */
function advanceCursor(s: Session, cursor: Cursor, duration: Rational): Cursor {
  if (s.editor.mode === 'satb') {
    const order = s.editor.satbOrder;
    const i = order.indexOf(cursor.laneId);
    if (i >= 0 && i < order.length - 1) return { laneId: order[i + 1]!, time: cursor.time };
    return { laneId: order[0] ?? cursor.laneId, time: add(cursor.time, duration) };
  }
  return { laneId: cursor.laneId, time: add(cursor.time, duration) };
}

/** 入力する長さ：連符の枠の中なら「1つ分」、それ以外は入力音価。 */
function inputLengthAt(s: Session, cursor: Cursor): Rational {
  const t = tupletAt(project(s), cursor.laneId, cursor.time);
  return t ? tupletInputDuration(t, cursor.time) : writtenToRational(s.editor.inputDuration);
}

// ---------------------------------------------------------------- pitch input

/** 鍵盤の音名ボタン：選択中なら音高だけ上書き、そうでなければカーソル位置に新規配置して前進。 */
export function inputPitch(s: Session, pitch: Pitch, force = false): ActionResult {
  const p = project(s);
  const sel = s.editor.selection;
  // 重音モード：音を選んで集め、「配置」で確定（カーソルは進めない）
  if (s.editor.stack && sel.length === 0 && s.editor.cursor) {
    const has = s.editor.stackPitches.some((x) => x.step === pitch.step && x.alter === pitch.alter && x.octave === pitch.octave);
    const stackPitches = has
      ? s.editor.stackPitches.filter((x) => !(x.step === pitch.step && x.alter === pitch.alter && x.octave === pitch.octave))
      : [...s.editor.stackPitches, pitch].sort((a, b) => midiOf(a) - midiOf(b));
    return {
      session: withEditor(s, { stackPitches }),
      message: stackPitches.length ? `重音：${stackPitches.map(formatPitch).join('・')}（「配置」で確定）` : '重音：音を選んでください',
      ...(stackPitches.length ? { sound: stackPitches } : {}),
    };
  }
  if (sel.length === 1) {
    const r = applyCommand(s, replacePitch(p, sel[0]!, pitch, { breakTies: force }));
    return r.confirm || r.message ? r : { ...r, sound: [pitch] };
  }
  if (sel.length > 1) return { session: s, message: '複数選択中は音名で上書きできません' };
  const cursor = s.editor.cursor;
  if (!cursor) return { session: s, message: '入力位置をタップしてください' };
  const duration = inputLengthAt(s, cursor);
  const r = insertEvent(p, { laneId: cursor.laneId, onset: cursor.time, duration, pitch });
  if (!r.ok) return { session: s, message: r.error.code === 'occupied' ? '空きが足りません（既存の音を上書きしません）' : r.error.message };
  const nextCursor = advanceCursor(s, cursor, duration);
  return {
    ...applyCommand(s, r, { cursor: nextCursor, lastInputId: r.id, targetLaneId: nextCursor.laneId }),
    sound: [pitch],
  };
}

/** 物理キーボード：直前の確定音（休符は参照しない）に最も近い音高を選ぶ。 */
export function referencePitchFor(p: Project, laneId: Id, before: Rational): Pitch {
  const prev = laneEvents(p, laneId)
    .filter((e): e is NoteEvent => e.kind === 'note' && le(eventEnd(e), before))
    .pop();
  return prev ? prev.pitch : getLane(p, laneId).referencePitch;
}

export function inputPitchClass(s: Session, step: Step, alter: Alter, force = false): ActionResult {
  const p = project(s);
  const selId = s.editor.selection[0];
  const sel = selId ? p.events[selId] : undefined;
  const laneId = sel?.laneId ?? s.editor.cursor?.laneId ?? s.editor.targetLaneId;
  const time = sel?.onset ?? s.editor.cursor?.time ?? ZERO;
  return inputPitch(s, nearestPitch(step, alter, referencePitchFor(p, laneId, time)), force);
}

export function inputRest(s: Session): ActionResult {
  const p = project(s);
  if (s.editor.selection.length > 0) return applyCommand(s, toRest(p, s.editor.selection));
  const cursor = s.editor.cursor;
  if (!cursor) return { session: s, message: '入力位置をタップしてください' };
  const duration = inputLengthAt(s, cursor);
  const r = insertEvent(p, { laneId: cursor.laneId, onset: cursor.time, duration });
  if (!r.ok) return { session: s, message: r.error.code === 'occupied' ? '空きが足りません' : r.error.message };
  const nextCursor = advanceCursor(s, cursor, duration);
  return applyCommand(s, r, { cursor: nextCursor, lastInputId: null, targetLaneId: nextCursor.laneId });
}

/** 固定ド：alter を絶対値で設定。 */
export function applyAlter(s: Session, alter: Alter, force = false): ActionResult {
  const ids = pitchTargets(s);
  if (ids.length === 0) return { session: s, message: '臨時記号を付ける音がありません' };
  const r = applyCommand(s, setAlter(project(s), ids, alter, { breakTies: force }));
  return withSound(r, ids);
}

/**
 * 臨時記号ボタン。固定ドでは絶対値、移動ドでは「階名に対応する音階音」からの ±半音として解釈する。
 * delta = -2..2（0 は補正なし＝音階音に戻す）。
 */
export function applyAccidentalButton(s: Session, delta: number, force = false): ActionResult {
  if (s.editor.solfege === 'fixed') return applyAlter(s, delta as Alter, force);
  const ids = pitchTargets(s);
  if (ids.length === 0) return { session: s, message: '臨時記号を付ける音がありません' };
  const p = project(s);
  const updates = new Map<Id, Pitch>();
  for (const id of ids) {
    const e = p.events[id];
    if (!e || e.kind !== 'note') continue;
    const scale = movableScale(keyAt(p, e.onset), s.editor.minorBase);
    const r = resolveDegree(scale, degreeOfStep(scale, e.pitch.step), delta);
    if (!r) return { session: s, message: 'その音は臨時記号の範囲（±2）を超えます' };
    updates.set(id, { ...e.pitch, alter: r.alter });
  }
  let proj = p;
  for (const [id, pitch] of updates) {
    const r = replacePitch(proj, id, pitch, { breakTies: true });
    if (!r.ok) return { session: s, message: r.error.message };
    proj = r.project;
  }
  // タイ解除の確認は一括で
  const removed = p.ties.length - proj.ties.length;
  if (removed > 0 && !force) return { session: s, confirm: '音高の変更でタイが成り立たなくなります。タイを解除しますか？' };
  return withSound(applyCommand(s, { ok: true, project: proj }), ids);
}

export function applyOctave(s: Session, delta: number, force = false): ActionResult {
  const ids = pitchTargets(s);
  if (ids.length === 0) return { session: s, message: 'オクターブを変える音がありません' };
  const r = applyCommand(s, shiftOctave(project(s), ids, delta, { breakTies: force }));
  return withSound(r, ids);
}

function withSound(r: ActionResult, ids: readonly Id[]): ActionResult {
  if (r.confirm || r.message) return r;
  const p = r.session.history.present;
  const sound = ids.map((id) => p.events[id]).flatMap((e) => (e?.kind === 'note' ? [e.pitch] : []));
  return { ...r, sound };
}

// ---------------------------------------------------------------- selection / cursor

/**
 * 空欄タップ：グリッドに吸着。既存音の端がグリッド外でも吸着候補にする。
 * 選択・直前入力を解除。
 */
export function tapBlank(s: Session, laneId: Id, time: Rational): ActionResult {
  const p = project(s);
  let t = floorTo(max(time, ZERO), s.editor.grid);
  // 直前のイベント終端（グリッド外の端）を候補に
  for (const e of laneEvents(p, laneId)) {
    const end = eventEnd(e);
    if (gt(end, t) && le(end, time)) t = end;
  }
  // 既存イベント内に入ってしまう場合はその終端へ
  const inside = eventAt(p, laneId, t);
  if (inside) t = eventEnd(inside);
  return { session: withEditor(s, { cursor: { laneId, time: t }, selection: [], lastInputId: null, targetLaneId: laneId }) };
}

export function tapEvent(s: Session, id: Id, additive = false): ActionResult {
  const e = project(s).events[id];
  if (!e) return { session: s };
  const selection = additive
    ? s.editor.selection.includes(id)
      ? s.editor.selection.filter((x) => x !== id)
      : [...s.editor.selection, id]
    : [id];
  return {
    session: withEditor(s, { selection, cursor: null, lastInputId: null, targetLaneId: e.laneId }),
    ...(e.kind === 'note' && !additive ? { sound: [e.pitch] } : {}),
  };
}

export function clearSelection(s: Session): ActionResult {
  const p = project(s);
  const first = s.editor.selection.map((id) => p.events[id]).find(Boolean);
  const cursor = first ? { laneId: first.laneId, time: eventEnd(first) } : s.editor.cursor;
  return { session: withEditor(s, { selection: [], cursor }) };
}

export function setTargetLane(s: Session, laneId: Id): ActionResult {
  const cursor = s.editor.cursor ? { laneId, time: s.editor.cursor.time } : null;
  return { session: withEditor(s, { targetLaneId: laneId, cursor, lastInputId: null, selection: cursor ? [] : s.editor.selection }) };
}

/** 矢印キー：左右はグリッド単位でカーソル移動（選択中は隣のイベントへ）、上下はレーン移動。 */
export function moveCursor(s: Session, dir: 'left' | 'right' | 'up' | 'down'): ActionResult {
  const p = project(s);
  const lanes = p.lanes.map((l) => l.id);
  const selId = s.editor.selection[0];
  const sel = selId ? p.events[selId] : undefined;
  if (sel && (dir === 'left' || dir === 'right')) {
    const evs = laneEvents(p, sel.laneId);
    const i = evs.findIndex((e) => e.id === sel.id);
    const n = evs[dir === 'left' ? i - 1 : i + 1];
    if (n) return tapEvent(s, n.id);
    return { session: s };
  }
  const cur = s.editor.cursor ?? (sel ? { laneId: sel.laneId, time: sel.onset } : { laneId: s.editor.targetLaneId, time: ZERO });
  if (dir === 'up' || dir === 'down') {
    const i = lanes.indexOf(cur.laneId);
    const j = Math.min(lanes.length - 1, Math.max(0, i + (dir === 'up' ? -1 : 1)));
    return { session: withEditor(s, { cursor: { laneId: lanes[j]!, time: cur.time }, targetLaneId: lanes[j]!, selection: [], lastInputId: null }) };
  }
  const end = totalLength(computeMeasures(p));
  let t = dir === 'left' ? sub(cur.time, s.editor.grid) : add(cur.time, s.editor.grid);
  if (lt(t, ZERO)) t = ZERO;
  if (gt(t, end)) t = end;
  return { session: withEditor(s, { cursor: { laneId: cur.laneId, time: t }, selection: [], lastInputId: null }) };
}

// ---------------------------------------------------------------- edit commands

export function deleteSelection(s: Session): ActionResult {
  const p = project(s);
  const ids = s.editor.selection.length > 0 ? [...s.editor.selection] : s.editor.lastInputId ? [s.editor.lastInputId] : [];
  if (ids.length === 0) return { session: s, message: '削除する音を選んでください' };
  const first = ids.map((id) => p.events[id]).find(Boolean)!;
  return applyCommand(s, deleteEvents(p, ids), {
    selection: [],
    lastInputId: null,
    cursor: { laneId: first.laneId, time: first.onset },
  });
}

/** 選択音をカーソル…ではなく、指定時刻で分割（UI のハサミ）。省略時は中央をグリッドに吸着。 */
export function splitSelection(s: Session, at?: Rational): ActionResult {
  const p = project(s);
  const id = s.editor.selection[0];
  const e = id ? p.events[id] : undefined;
  if (!e || s.editor.selection.length !== 1) return { session: s, message: '分割する音を1つ選んでください' };
  let mid = at;
  if (!mid) {
    const exact = add(e.onset, mul(e.duration, rat(1, 2)));
    const snapped = floorTo(exact, s.editor.grid);
    mid = gt(snapped, e.onset) ? snapped : exact;
  }
  const r = splitEvent(p, e.id, mid);
  return r.ok ? applyCommand(s, r, { selection: [r.firstId] }) : { session: s, message: r.error.message };
}

/** 選択中の音と、同じレーンで直後の音を結合。 */
export function mergeWithNext(s: Session, force = false): ActionResult {
  const p = project(s);
  const id = s.editor.selection[0];
  const e = id ? p.events[id] : undefined;
  if (!e) return { session: s, message: '結合する音を選んでください' };
  const next = laneEvents(p, e.laneId).find((x) => x.onset[0] * eventEnd(e)[1] === eventEnd(e)[0] * x.onset[1]);
  if (!next) return { session: s, message: '直後に隣接した音がありません' };
  return applyCommand(s, mergeEvents(p, e.id, next.id, { dropSecondLyrics: force }), { selection: [e.id] });
}

export function tieWithNext(s: Session): ActionResult {
  const p = project(s);
  const id = s.editor.selection[0];
  const e = id ? p.events[id] : undefined;
  if (!e) return { session: s, message: 'タイを付ける音を選んでください' };
  const next = laneEvents(p, e.laneId).find((x) => x.onset[0] * eventEnd(e)[1] === eventEnd(e)[0] * x.onset[1]);
  if (!next) return { session: s, message: '直後に隣接した音がありません' };
  return applyCommand(s, addTie(p, e.id, next.id));
}

export function fillSelectionLaneWithRests(s: Session): ActionResult {
  const p = project(s);
  const cur = s.editor.cursor;
  if (!cur) return { session: s, message: '空欄をタップしてください' };
  const end = totalLength(computeMeasures(p));
  const m = computeMeasures(p).find((x) => le(x.start, cur.time) && lt(cur.time, add(x.start, x.length)));
  const r = fillRests(p, cur.laneId, m ? m.start : cur.time, m ? add(m.start, m.length) : end);
  return r.ok ? applyCommand(s, r) : { session: s, message: r.error.message };
}

// ---------------------------------------------------------------- settings / history

export function setInputDuration(s: Session, d: WrittenDuration): ActionResult {
  return { session: withEditor(s, { inputDuration: d }) };
}
export function setGrid(s: Session, grid: Rational): ActionResult {
  return { session: withEditor(s, { grid }) };
}
export function setMode(s: Session, mode: InputMode): ActionResult {
  const lane = mode === 'satb' ? (s.editor.satbOrder[0] ?? s.editor.targetLaneId) : s.editor.targetLaneId;
  const cursor = s.editor.cursor ? { laneId: lane, time: s.editor.cursor.time } : s.editor.cursor;
  const next = withEditor(s, { mode, cursor, targetLaneId: lane });
  if (mode === 'lyric') {
    const sel = selectFirstSingable(next);
    return { session: sel, message: lyricTarget(sel) ? '歌詞を入力して Enter（確定して次の音へ）' : '先に音を入力してください' };
  }
  return { session: next };
}
export function setAudition(s: Session, on: boolean): ActionResult {
  return { session: withEditor(s, { audition: on }) };
}

/** Undo/Redo 後は存在しない ID の選択を外す。 */
function sanitize(s: Session): Session {
  const p = project(s);
  return withEditor(s, {
    selection: s.editor.selection.filter((id) => p.events[id]),
    lastInputId: s.editor.lastInputId && p.events[s.editor.lastInputId] ? s.editor.lastInputId : null,
  });
}
export function undo(s: Session): ActionResult {
  return { session: sanitize({ ...s, history: historyUndo(s.history) }) };
}
export function redo(s: Session): ActionResult {
  return { session: sanitize({ ...s, history: historyRedo(s.history) }) };
}
export function replaceProject(s: Session, p: Project): ActionResult {
  return { session: { ...createSession(p), editor: { ...createSession(p).editor, inputDuration: s.editor.inputDuration, grid: s.editor.grid } } };
}
