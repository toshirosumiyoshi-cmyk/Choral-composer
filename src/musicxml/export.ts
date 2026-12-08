/**
 * 正規モデル → MusicXML 4.0（score-partwise、非圧縮）。決定的な変換器。
 *
 * - 合唱は1声部1パート、ピアノは1パート2譜表（lane.staff / lane.voice）。
 * - 小節線をまたぐ音・単一の音符で書けない長さは、記譜用の派生データとして分割し自動タイでつなぐ
 *   （正規モデルは改変しない）。
 * - 未入力の空欄は fillBlanks=true のとき休符として出力。false なら ExportError。
 * - 歌詞・スラー・明示タイ・テンポ・練習番号・調号/拍子の変更を出力。
 */
import { decomposeDuration, rationalToWritten, writtenToRational } from '../domain/durations';
import { keyAlter } from '../domain/keys';
import { computeMeasures, type MeasureInfo } from '../domain/measures';
import { eventEnd, laneEvents } from '../domain/project';
import { add, div, eq, gt, lcm, lt, max, min, sub, type Rational } from '../domain/rational';
import type { Alter, Pitch } from '../domain/pitch';
import type { ClefKind, Id, Lane, Lyric, MusicEvent, NoteEvent, Part, Project, WrittenDuration } from '../domain/types';
import { validateProject } from '../domain/validate';

export interface ExportOptions {
  /** 空欄を休符として出力する（false なら空欄があるとエラー）。 */
  fillBlanks?: boolean;
  /** 出力日（テスト用に固定できる）。 */
  date?: string;
}

export interface ExportProblem {
  readonly code: string;
  readonly message: string;
  readonly laneId?: Id;
  readonly measure?: number;
  readonly eventId?: Id;
}

export class ExportError extends Error {
  constructor(public readonly problems: readonly ExportProblem[]) {
    super(problems.map((p) => p.message).join('\n'));
    this.name = 'ExportError';
  }
}

export interface ExportResult {
  readonly xml: string;
  readonly divisions: number;
  /** 休符として補った空欄の数。 */
  readonly filledBlanks: number;
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------- 中間表現

interface Piece {
  kind: 'note' | 'rest' | 'measureRest';
  duration: Rational;
  written?: WrittenDuration;
  pitches: Pitch[]; // 重音は複数
  event?: MusicEvent; // 元イベント（空欄の休符は undefined）
  chordEvents: NoteEvent[];
  firstOfEvent: boolean;
  lastOfEvent: boolean;
  tieStop: boolean;
  tieStart: boolean;
}

const TYPE_NAMES: Record<number, string> = { 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: '16th', 32: '32nd' };
const ACC_NAMES: Record<number, string> = { [-2]: 'flat-flat', [-1]: 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp' };

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // XML 1.0 で禁止の制御文字を除去
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

/** 記譜可能な音価列に分ける（単一音符で書ければそれ、無理なら貪欲分解）。 */
function notate(d: Rational): WrittenDuration[] | null {
  const single = rationalToWritten(d);
  if (single) return [single];
  return decomposeDuration(d);
}

/** 1レーン・1小節の中間表現を作る。 */
function buildLaneMeasure(
  lane: Lane,
  m: MeasureInfo,
  events: MusicEvent[],
  tiedFrom: ReadonlySet<Id>,
  tiedTo: ReadonlySet<Id>,
  fillBlanks: boolean,
  problems: ExportProblem[],
  counters: { blanks: number },
  laneActive: boolean,
): Piece[] {
  const mStart = m.start;
  const mEnd = add(m.start, m.length);
  const inMeasure = events.filter((e) => lt(e.onset, mEnd) && gt(eventEnd(e), mStart));
  if (inMeasure.length === 0) {
    if (laneActive && !fillBlanks) {
      problems.push({ code: 'blank', message: `${lane.name} の第${m.number}小節が空欄です`, laneId: lane.id, measure: m.number });
    } else if (laneActive) counters.blanks++;
    return [{ kind: 'measureRest', duration: m.length, pitches: [], chordEvents: [], firstOfEvent: true, lastOfEvent: true, tieStart: false, tieStop: false }];
  }
  // 重音グループをまとめる
  const groups: MusicEvent[][] = [];
  for (const e of inMeasure) {
    const last = groups[groups.length - 1];
    const head = last?.[0];
    if (
      head &&
      e.kind === 'note' &&
      head.kind === 'note' &&
      e.chordGroupId !== undefined &&
      e.chordGroupId === head.chordGroupId &&
      eq(e.onset, head.onset)
    )
      last!.push(e);
    else groups.push([e]);
  }

  const pieces: Piece[] = [];
  let cursor = mStart;
  const pushBlank = (from: Rational, to: Rational) => {
    if (!fillBlanks) {
      problems.push({ code: 'blank', message: `${lane.name} の第${m.number}小節に空欄があります`, laneId: lane.id, measure: m.number });
      return;
    }
    counters.blanks++;
    const ws = notate(sub(to, from));
    if (!ws) {
      problems.push({ code: 'notatable', message: `${lane.name} 第${m.number}小節の空欄の長さを記譜できません`, laneId: lane.id, measure: m.number });
      return;
    }
    for (const w of ws)
      pieces.push({ kind: 'rest', duration: writtenRational(w), written: w, pitches: [], chordEvents: [], firstOfEvent: true, lastOfEvent: true, tieStart: false, tieStop: false });
  };

  for (const g of groups) {
    const e = g[0]!;
    const segStart = max(e.onset, mStart);
    const segEnd = min(eventEnd(e), mEnd);
    if (lt(cursor, segStart)) pushBlank(cursor, segStart);
    const ws = notate(sub(segEnd, segStart));
    if (!ws) {
      problems.push({ code: 'notatable', message: `${lane.name} 第${m.number}小節：記譜できない長さの音があります（連符は Phase 3）`, laneId: lane.id, measure: m.number, eventId: e.id });
      cursor = segEnd;
      continue;
    }
    const startsHere = eq(segStart, e.onset);
    const endsHere = eq(segEnd, eventEnd(e));
    // 休符が小節全体を占める → 全小節休符
    if (e.kind === 'rest' && eq(segStart, mStart) && eq(segEnd, mEnd) && inMeasure.length === 1) {
      pieces.push({ kind: 'measureRest', duration: m.length, pitches: [], event: e, chordEvents: [], firstOfEvent: startsHere, lastOfEvent: endsHere, tieStart: false, tieStop: false });
      cursor = segEnd;
      continue;
    }
    ws.forEach((w, i) => {
      const first = startsHere && i === 0;
      const last = endsHere && i === ws.length - 1;
      const isNote = e.kind === 'note';
      pieces.push({
        kind: isNote ? 'note' : 'rest',
        duration: writtenRational(w),
        written: w,
        pitches: isNote ? (g as NoteEvent[]).map((n) => n.pitch) : [],
        event: e,
        chordEvents: isNote ? (g as NoteEvent[]) : [],
        firstOfEvent: first,
        lastOfEvent: last,
        // 自動タイ（同じイベントの分割）と明示タイ
        tieStop: isNote && (!first || (startsHere && i === 0 && tiedTo.has(e.id))),
        tieStart: isNote && (!last || (endsHere && i === ws.length - 1 && tiedFrom.has(e.id))),
      });
    });
    cursor = segEnd;
  }
  if (lt(cursor, mEnd)) pushBlank(cursor, mEnd);
  return pieces;
}

const writtenRational = writtenToRational;

function clefXml(clef: ClefKind, number?: number): string {
  const n = number !== undefined ? ` number="${number}"` : '';
  switch (clef) {
    case 'treble':
      return `<clef${n}><sign>G</sign><line>2</line></clef>`;
    case 'treble8vb':
      return `<clef${n}><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>`;
    case 'bass':
      return `<clef${n}><sign>F</sign><line>4</line></clef>`;
  }
}

function toDivisions(r: Rational, divisions: number): number {
  const q = div(r, [1, 1]);
  const v = (q[0] * divisions) / q[1];
  if (!Number.isInteger(v)) throw new Error(`divisions ${divisions} で表せない長さです: ${q[0]}/${q[1]}`);
  return v;
}

// ---------------------------------------------------------------- 本体

export function exportMusicXml(project: Project, opts: ExportOptions = {}): ExportResult {
  const structural = validateProject(project).filter((i) => i.severity === 'error');
  if (structural.length > 0) throw new ExportError(structural.map((i) => ({ code: i.code, message: i.message })));

  const fillBlanks = opts.fillBlanks ?? false;
  const measures = computeMeasures(project);
  const problems: ExportProblem[] = [];
  const warnings: string[] = [];
  const counters = { blanks: 0 };
  const tiedFrom = new Set(project.ties.map((t) => t.from));
  const tiedTo = new Set(project.ties.map((t) => t.to));

  // 中間表現：part → lane → measure → pieces
  const lanesByPart = new Map<Id, Lane[]>();
  for (const l of project.lanes) {
    const arr = lanesByPart.get(l.partId) ?? [];
    arr.push(l);
    lanesByPart.set(l.partId, arr);
  }
  const built = new Map<Id, Piece[][]>();
  for (const lane of project.lanes) {
    const evs = laneEvents(project, lane.id);
    // 何も入っていないレーンは「活動していない」→ 全小節休符で埋め、空欄扱いしない
    const active = evs.length > 0;
    built.set(
      lane.id,
      measures.map((m) => buildLaneMeasure(lane, m, evs, tiedFrom, tiedTo, fillBlanks, problems, counters, active)),
    );
  }
  if (problems.length > 0) throw new ExportError(problems);

  // divisions：すべての長さ・小節長を整数で表せる最小値
  let divisions = 1;
  for (const m of measures) divisions = lcm(divisions, m.length[1]);
  for (const pieces of built.values()) for (const mp of pieces) for (const pc of mp) divisions = lcm(divisions, pc.duration[1]);
  if (divisions > 16383) warnings.push(`divisions が大きくなりました（${divisions}）。読み込めないソフトがあります`);

  // 歌詞の索引
  const lyricsByNote = new Map<Id, Lyric[]>();
  for (const l of project.lyrics) {
    const arr = lyricsByNote.get(l.noteId) ?? [];
    arr.push(l);
    lyricsByNote.set(l.noteId, arr);
  }
  // メリスマの継続先：番号と、最後かどうか
  const extendInfo = new Map<Id, { verse: number; last: boolean }[]>();
  for (const l of project.lyrics) {
    (l.extendTo ?? []).forEach((id, i, arr) => {
      const list = extendInfo.get(id) ?? [];
      list.push({ verse: l.verse, last: i === arr.length - 1 });
      extendInfo.set(id, list);
    });
  }

  const out: string[] = [];
  const w = (s: string) => out.push(s);
  w('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  w('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  w('<score-partwise version="4.0">');
  w(`  <work><work-title>${escapeXml(project.metadata.title)}</work-title></work>`);
  w('  <identification>');
  if (project.metadata.composer) w(`    <creator type="composer">${escapeXml(project.metadata.composer)}</creator>`);
  w('    <encoding>');
  w('      <software>choral-composer</software>');
  w(`      <encoding-date>${escapeXml(opts.date ?? new Date().toISOString().slice(0, 10))}</encoding-date>`);
  w('    </encoding>');
  w('  </identification>');

  // part-list（合唱パートは括弧でまとめる）
  w('  <part-list>');
  const voiceParts = project.parts.filter((x) => x.kind === 'voice');
  let groupOpen = false;
  project.parts.forEach((part) => {
    if (part.kind === 'voice' && !groupOpen && voiceParts.length > 1) {
      w('    <part-group type="start" number="1"><group-symbol>bracket</group-symbol><group-barline>yes</group-barline></part-group>');
      groupOpen = true;
    }
    if (part.kind !== 'voice' && groupOpen) {
      w('    <part-group type="stop" number="1"/>');
      groupOpen = false;
    }
    w(`    <score-part id="${escapeXml(part.id)}"><part-name>${escapeXml(part.name)}</part-name></score-part>`);
  });
  if (groupOpen) w('    <part-group type="stop" number="1"/>');
  w('  </part-list>');

  const hasPickup = measures[0]?.isPickup ?? false;
  project.parts.forEach((part, partIndex) => {
    const lanes = (lanesByPart.get(part.id) ?? []).slice().sort((a, b) => a.staff - b.staff || a.voice - b.voice);
    w(`  <part id="${escapeXml(part.id)}">`);
    const slurNumbers = new Map<Id, number>();
    measures.forEach((m, mi) => {
      const num = hasPickup ? m.number - 1 : m.number;
      w(`    <measure number="${num}"${m.isPickup ? ' implicit="yes"' : ''}>`);
      writeAttributes(w, part, lanes, m, mi === 0, divisions);
      if (partIndex === 0) writeMeasureDirections(w, project, m, mi === 0);
      // 臨時記号の表示状態（譜表ごと、小節ごとにリセット）
      const accState = new Map<number, Map<string, number>>();
      lanes.forEach((lane, li) => {
        const pieces = built.get(lane.id)![mi]!;
        const state = accState.get(lane.staff) ?? new Map<string, number>();
        accState.set(lane.staff, state);
        for (const pc of pieces) writePiece(w, pc, lane, part, m, divisions, state, lyricsByNote, extendInfo, slurNumbers, project);
        if (li < lanes.length - 1) w(`      <backup><duration>${toDivisions(m.length, divisions)}</duration></backup>`);
      });
      if (mi === measures.length - 1) w('      <barline location="right"><bar-style>light-heavy</bar-style></barline>');
      w('    </measure>');
    });
    w('  </part>');
  });
  w('</score-partwise>');
  return { xml: out.join('\n') + '\n', divisions, filledBlanks: counters.blanks, warnings };
}

function writeAttributes(w: (s: string) => void, part: Part, lanes: Lane[], m: MeasureInfo, first: boolean, divisions: number) {
  if (!first && !m.keyChanged && !m.meterChanged) return;
  w('      <attributes>');
  if (first) w(`        <divisions>${divisions}</divisions>`);
  if (first || m.keyChanged) w(`        <key><fifths>${m.key.fifths}</fifths><mode>${m.key.mode}</mode></key>`);
  if (first || m.meterChanged) w(`        <time><beats>${m.meter.beats}</beats><beat-type>${m.meter.beatType}</beat-type></time>`);
  if (first) {
    if (part.staves > 1) w(`        <staves>${part.staves}</staves>`);
    const byStaff = new Map<number, Lane>();
    for (const l of lanes) if (!byStaff.has(l.staff)) byStaff.set(l.staff, l);
    for (const [staff, l] of [...byStaff.entries()].sort((a, b) => a[0] - b[0]))
      w(`        ${clefXml(l.clef, part.staves > 1 ? staff : undefined)}`);
  }
  w('      </attributes>');
}

function writeMeasureDirections(w: (s: string) => void, p: Project, m: MeasureInfo, first: boolean) {
  if (m.rehearsal)
    w(`      <direction placement="above"><direction-type><rehearsal>${escapeXml(m.rehearsal)}</rehearsal></direction-type></direction>`);
  const tempo = m.tempo ?? (first ? p.tempo : undefined);
  if (tempo !== undefined)
    w(
      `      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${tempo}</per-minute></metronome></direction-type><sound tempo="${tempo}"/></direction>`,
    );
}

function writePiece(
  w: (s: string) => void,
  pc: Piece,
  lane: Lane,
  part: Part,
  m: MeasureInfo,
  divisions: number,
  accState: Map<string, number>,
  lyricsByNote: Map<Id, Lyric[]>,
  extendInfo: Map<Id, { verse: number; last: boolean }[]>,
  slurNumbers: Map<Id, number>,
  p: Project,
) {
  const staff = part.staves > 1 ? `<staff>${lane.staff}</staff>` : '';
  const voice = `<voice>${lane.voice}</voice>`;
  const dur = toDivisions(pc.duration, divisions);
  if (pc.kind === 'measureRest') {
    w(`      <note><rest measure="yes"/><duration>${dur}</duration>${voice}${staff}</note>`);
    return;
  }
  if (pc.kind === 'rest') {
    w(`      <note><rest/><duration>${dur}</duration>${voice}<type>${TYPE_NAMES[pc.written!.denominator]}</type>${'<dot/>'.repeat(pc.written!.dots)}${staff}</note>`);
    return;
  }
  const notes = pc.chordEvents;
  notes.forEach((ev, i) => {
    const pt = ev.pitch;
    const parts: string[] = ['<note>'];
    if (i > 0) parts.push('<chord/>');
    parts.push(`<pitch><step>${pt.step}</step>${pt.alter !== 0 ? `<alter>${pt.alter}</alter>` : ''}<octave>${pt.octave}</octave></pitch>`);
    parts.push(`<duration>${dur}</duration>`);
    if (pc.tieStop) parts.push('<tie type="stop"/>');
    if (pc.tieStart) parts.push('<tie type="start"/>');
    parts.push(voice);
    parts.push(`<type>${TYPE_NAMES[pc.written!.denominator]}</type>`);
    parts.push('<dot/>'.repeat(pc.written!.dots));
    // 臨時記号：タイの継続音には付けない
    const key = `${pt.step}${pt.octave}`;
    const expected = accState.has(key) ? accState.get(key)! : keyAlter(pt.step, m.key.fifths);
    if (!pc.tieStop) {
      if (pt.alter !== expected) parts.push(`<accidental>${ACC_NAMES[pt.alter as Alter]}</accidental>`);
      accState.set(key, pt.alter);
    }
    parts.push(staff);
    // notations
    const nots: string[] = [];
    if (pc.tieStop) nots.push('<tied type="stop"/>');
    if (pc.tieStart) nots.push('<tied type="start"/>');
    if (i === 0) {
      for (const s of p.slurs) {
        if (s.end === ev.id && pc.lastOfEvent && slurNumbers.has(s.id)) {
          nots.push(`<slur type="stop" number="${slurNumbers.get(s.id)}"/>`);
          slurNumbers.delete(s.id);
        }
      }
      for (const s of p.slurs) {
        if (s.start === ev.id && pc.firstOfEvent) {
          const used = new Set(slurNumbers.values());
          let n = 1;
          while (used.has(n)) n++;
          slurNumbers.set(s.id, n);
          nots.push(`<slur type="start" number="${n}"/>`);
        }
      }
    }
    if (nots.length > 0) parts.push(`<notations>${nots.join('')}</notations>`);
    // 歌詞（発音の最初の断片のみ）
    if (i === 0 && pc.firstOfEvent && lane.lyrics) {
      for (const l of (lyricsByNote.get(ev.id) ?? []).sort((a, b) => a.verse - b.verse)) {
        const ext = l.extendTo && l.extendTo.length > 0 ? '<extend type="start"/>' : '';
        parts.push(`<lyric number="${l.verse}"><syllabic>${l.syllabic}</syllabic><text>${escapeXml(l.text)}</text>${ext}</lyric>`);
      }
      const own = new Set((lyricsByNote.get(ev.id) ?? []).map((l) => l.verse));
      for (const x of extendInfo.get(ev.id) ?? []) {
        if (!own.has(x.verse)) parts.push(`<lyric number="${x.verse}"><extend type="${x.last ? 'stop' : 'continue'}"/></lyric>`);
      }
    }
    parts.push('</note>');
    w(`      ${parts.join('')}`);
  });
}

/** 空欄を含むかどうか（UI の確認用）。 */
export function countBlanks(project: Project): number {
  try {
    exportMusicXml(project, { fillBlanks: false });
    return 0;
  } catch (e) {
    if (e instanceof ExportError) return e.problems.filter((x) => x.code === 'blank').length;
    throw e;
  }
}
