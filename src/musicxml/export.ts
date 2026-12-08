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
import type { ClefKind, Id, Lane, Lyric, Mark, MusicEvent, NoteEvent, Part, Project, TupletGroup, WrittenDuration } from '../domain/types';
import { validateProject } from '../domain/validate';
import { isPrimaryLane } from '../commands/lanes';
import { notateInTuplet, toActualLength, toWrittenLength, tupletEnd } from '../domain/tuplets';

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
  /** forward：追加レーン（divisi・独立 voice）の空き時間。音符を出さずに進む。 */
  kind: 'note' | 'rest' | 'measureRest' | 'forward';
  /** 小節内でのこの断片の開始時刻（絶対）。 */
  at: Rational;
  duration: Rational;
  tuplet?: TupletGroup;
  tupletStart?: boolean;
  tupletStop?: boolean;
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
  tuplets: readonly TupletGroup[],
  secondary = false,
): Piece[] {
  const mStart = m.start;
  const mEnd = add(m.start, m.length);
  const inMeasure = events.filter((e) => lt(e.onset, mEnd) && gt(eventEnd(e), mStart));
  const mTuplets = tuplets.filter((t) => lt(t.onset, mEnd) && gt(tupletEnd(t), mStart));
  // 追加レーンは活動していない小節を出力しない
  if (secondary && inMeasure.length === 0 && mTuplets.length === 0) return [];
  if (inMeasure.length === 0 && mTuplets.length === 0) {
    if (laneActive && !fillBlanks) {
      problems.push({ code: 'blank', message: `${lane.name} の第${m.number}小節が空欄です`, laneId: lane.id, measure: m.number });
    } else if (laneActive) counters.blanks++;
    return [{ kind: 'measureRest' as const, at: mStart, duration: m.length, pitches: [], chordEvents: [], firstOfEvent: true, lastOfEvent: true, tieStart: false, tieStop: false }];
  }
  const tupletById = new Map(mTuplets.map((t) => [t.id, t]));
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
    if (secondary) {
      pieces.push({ kind: 'forward', at: from, duration: sub(to, from), pitches: [], chordEvents: [], firstOfEvent: true, lastOfEvent: true, tieStart: false, tieStop: false });
      return;
    }
    if (!fillBlanks) {
      problems.push({ code: 'blank', message: `${lane.name} の第${m.number}小節に空欄があります`, laneId: lane.id, measure: m.number });
      return;
    }
    counters.blanks++;
    // 連符の区間ごとに分けて記譜する
    let c = from;
    while (lt(c, to)) {
      const tp = mTuplets.find((t) => !lt(c, t.onset) && lt(c, tupletEnd(t)));
      const nextStart = mTuplets.map((t) => t.onset).filter((s) => gt(s, c) && lt(s, to)).sort((a, b) => (lt(a, b) ? -1 : 1))[0];
      const segEnd = tp ? min(to, tupletEnd(tp)) : (nextStart ?? to);
      const ws = tp ? notateInTuplet(tp, c, segEnd) : notate(sub(segEnd, c));
      if (!ws) {
        problems.push({ code: 'notatable', message: `${lane.name} 第${m.number}小節の空欄の長さを記譜できません`, laneId: lane.id, measure: m.number });
        return;
      }
      for (const w of ws) {
        const d = tp ? toActualLength(tp, writtenRational(w)) : writtenRational(w);
        pieces.push({ kind: 'rest', at: c, duration: d, written: w, ...(tp ? { tuplet: tp } : {}), pitches: [], chordEvents: [], firstOfEvent: true, lastOfEvent: true, tieStart: false, tieStop: false });
        c = add(c, d);
      }
    }
  };

  for (const g of groups) {
    const e = g[0]!;
    const segStart = max(e.onset, mStart);
    const segEnd = min(eventEnd(e), mEnd);
    if (lt(cursor, segStart)) pushBlank(cursor, segStart);
    const tp = e.tupletIds?.[0] ? tupletById.get(e.tupletIds[0]) : undefined;
    const ws = tp ? notate(toWrittenLength(tp, sub(segEnd, segStart))) : notate(sub(segEnd, segStart));
    if (!ws) {
      problems.push({ code: 'notatable', message: `${lane.name} 第${m.number}小節：記譜できない長さの音があります（連符にしてください）`, laneId: lane.id, measure: m.number, eventId: e.id });
      cursor = segEnd;
      continue;
    }
    const startsHere = eq(segStart, e.onset);
    const endsHere = eq(segEnd, eventEnd(e));
    // 休符が小節全体を占める → 全小節休符
    if (!tp && e.kind === 'rest' && eq(segStart, mStart) && eq(segEnd, mEnd) && inMeasure.length === 1 && mTuplets.length === 0) {
      pieces.push({ kind: 'measureRest', at: mStart, duration: m.length, pitches: [], event: e, chordEvents: [], firstOfEvent: startsHere, lastOfEvent: endsHere, tieStart: false, tieStop: false });
      cursor = segEnd;
      continue;
    }
    let at = segStart;
    ws.forEach((w, i) => {
      const first = startsHere && i === 0;
      const last = endsHere && i === ws.length - 1;
      const isNote = e.kind === 'note';
      const d = tp ? toActualLength(tp, writtenRational(w)) : writtenRational(w);
      pieces.push({
        kind: isNote ? 'note' : 'rest',
        at,
        duration: d,
        ...(tp ? { tuplet: tp } : {}),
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
      at = add(at, d);
    });
    cursor = segEnd;
  }
  if (lt(cursor, mEnd)) pushBlank(cursor, mEnd);
  // 連符の括弧：各連符の最初と最後の断片
  for (const t of mTuplets) {
    const ps = pieces.filter((x) => x.tuplet?.id === t.id);
    if (ps.length > 0) {
      ps[0]!.tupletStart = true;
      ps[ps.length - 1]!.tupletStop = true;
    }
  }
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
    const laneTuplets = project.tuplets.filter((t) => t.laneId === lane.id);
    const active = evs.length > 0 || laneTuplets.length > 0;
    const secondary = !isPrimaryLane(project, lane);
    built.set(
      lane.id,
      measures.map((m) => buildLaneMeasure(lane, m, evs, tiedFrom, tiedTo, fillBlanks, problems, counters, active, laneTuplets, secondary)),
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
    const partDirections = pointDirections(project, part, partIndex === 0, lanes);
    measures.forEach((m, mi) => {
      const num = hasPickup ? m.number - 1 : m.number;
      w(`    <measure number="${num}"${m.isPickup ? ' implicit="yes"' : ''}>`);
      const bars = barlines(project, mi, mi === measures.length - 1);
      if (bars.left) w(`      ${bars.left}`);
      writeAttributes(w, part, lanes, m, mi === 0, divisions);
      if (partIndex === 0) writeMeasureDirections(w, project, m, mi === 0);
      // 時点の指示（強弱・松葉・文字・ペダル・和声ラベル）は最初のレーンの音の流れに差し込む
      const mEnd = add(m.start, m.length);
      const pending = partDirections
        .filter((d) => (d.atEnd ? gt(d.time, m.start) && !gt(d.time, mEnd) : !lt(d.time, m.start) && lt(d.time, mEnd)))
        .sort((a, b) => (lt(a.time, b.time) ? -1 : gt(a.time, b.time) ? 1 : (a.atEnd ? 0 : 1) - (b.atEnd ? 0 : 1)));
      const flush = (pos: Rational, upTo: Rational | null) => {
        while (pending.length > 0 && (upTo === null || !gt(pending[0]!.time, upTo))) {
          const d = pending.shift()!;
          const off = toDivisions(sub(d.time, pos), divisions);
          w(`      ${d.xml(off !== 0 ? `<offset>${off}</offset>` : '')}`);
        }
      };
      // 臨時記号の表示状態（譜表ごと、小節ごとにリセット）
      const accState = new Map<number, Map<string, number>>();
      const written = lanes.filter((lane) => built.get(lane.id)![mi]!.length > 0);
      written.forEach((lane, li) => {
        const pieces = built.get(lane.id)![mi]!;
        const state = accState.get(lane.staff) ?? new Map<string, number>();
        accState.set(lane.staff, state);
        if (li > 0) w(`      <backup><duration>${toDivisions(m.length, divisions)}</duration></backup>`);
        for (const pc of pieces) {
          if (li === 0) flush(pc.at, pc.at);
          writePiece(w, pc, lane, part, m, divisions, state, lyricsByNote, extendInfo, slurNumbers, project);
        }
        if (li === 0) flush(mEnd, null);
      });
      if (bars.right) w(`      ${bars.right}`);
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

interface PointDirection {
  time: Rational;
  /** true：範囲の終わり（その時刻で終わる小節に置く）。 */
  atEnd?: boolean;
  /** offset 要素（空文字可）を受け取って direction 要素を返す。 */
  xml: (offset: string) => string;
}

/** 文字の指示のうち、再生の飛び先を持つもの（sound 要素）。 */
function navigationSound(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim().toLowerCase();
  if (t.startsWith('d.c.') || t.startsWith('da capo')) return '<sound dacapo="yes"/>';
  if (t.startsWith('d.s.') || t.startsWith('dal segno')) return '<sound dalsegno="segno"/>';
  if (t === 'fine') return '<sound fine="yes"/>';
  if (t.startsWith('to coda')) return '<sound tocoda="coda"/>';
  return '';
}

/**
 * このパートに出す指示：
 * - 強弱・松葉：all＝全パート、レーン指定＝そのレーンのパート（譜表）
 * - 文字・セーニョ・コーダ：all＝最上段のパートのみ、レーン指定＝そのパート
 * - ペダル：ピアノのパート（all のときは下の譜表）
 * - 和声ラベル：最上段のパート
 */
function pointDirections(p: Project, part: Part, top: boolean, lanes: Lane[]): PointDirection[] {
  const out: PointDirection[] = [];
  const laneById = new Map(lanes.map((l) => [l.id, l]));
  const wedgeNumbers = new Map<Id, number>();
  const sorted = [...p.directions].sort((a, b) => (lt(a.time, b.time) ? -1 : gt(a.time, b.time) ? 1 : 0));
  for (const d of sorted) {
    const lane = d.target === 'all' ? undefined : laneById.get(d.target);
    if (d.target !== 'all' && !lane) continue;
    if (d.target === 'all' && (d.kind === 'words' || d.kind === 'segno' || d.kind === 'coda') && !top) continue;
    if (d.kind === 'pedal' && part.kind !== 'piano') continue;
    const staffNo = lane?.staff ?? (d.kind === 'pedal' ? part.staves : 1);
    const staff = part.staves > 1 ? `<staff>${staffNo}</staff>` : '';
    switch (d.kind) {
      case 'dynamic':
        out.push({
          time: d.time,
          xml: (off) => `<direction placement="below"><direction-type><dynamics><${d.value}/></dynamics></direction-type>${off}${staff}</direction>`,
        });
        break;
      case 'wedge': {
        // 重なる松葉に番号を振る
        const busy = new Set(
          [...wedgeNumbers.entries()]
            .filter(([id]) => {
              const o = p.directions.find((x) => x.id === id)!;
              return gt(o.end!, d.time) && (o.target === d.target || o.target === 'all' || d.target === 'all');
            })
            .map(([, n]) => n),
        );
        let n = 1;
        while (busy.has(n)) n++;
        wedgeNumbers.set(d.id, n);
        out.push({
          time: d.time,
          xml: (off) => `<direction placement="below"><direction-type><wedge type="${d.value}" number="${n}"/></direction-type>${off}${staff}</direction>`,
        });
        out.push({
          time: d.end!,
          atEnd: true,
          xml: (off) => `<direction placement="below"><direction-type><wedge type="stop" number="${n}"/></direction-type>${off}${staff}</direction>`,
        });
        break;
      }
      case 'words':
        out.push({
          time: d.time,
          xml: (off) =>
            `<direction placement="above"><direction-type><words>${escapeXml(d.value)}</words></direction-type>${off}${staff}${navigationSound(d.value)}</direction>`,
        });
        break;
      case 'segno':
        out.push({
          time: d.time,
          xml: (off) => `<direction placement="above"><direction-type><segno/></direction-type>${off}${staff}<sound segno="segno"/></direction>`,
        });
        break;
      case 'coda':
        out.push({
          time: d.time,
          xml: (off) => `<direction placement="above"><direction-type><coda/></direction-type>${off}${staff}<sound coda="coda"/></direction>`,
        });
        break;
      case 'pedal':
        out.push({
          time: d.time,
          xml: (off) => `<direction placement="below"><direction-type><pedal type="start" line="yes"/></direction-type>${off}${staff}<sound damper-pedal="yes"/></direction>`,
        });
        out.push({
          time: d.end!,
          atEnd: true,
          xml: (off) => `<direction placement="below"><direction-type><pedal type="stop" line="yes"/></direction-type>${off}${staff}<sound damper-pedal="no"/></direction>`,
        });
        break;
    }
  }
  if (top) {
    for (const h of p.harmonies) {
      out.push({
        time: h.time,
        xml: (off) => `<direction placement="above"><direction-type><words>${escapeXml(h.label)}</words></direction-type>${off}</direction>`,
      });
    }
  }
  return out;
}

/** 反復・番括弧・終止線。 */
function barlines(p: Project, mi: number, last: boolean): { left: string; right: string } {
  const def = p.measures[mi] ?? {};
  const prev = mi > 0 ? p.measures[mi - 1] : undefined;
  const next = p.measures[mi + 1];
  const endingNo = def.ending?.split(',').join(', ');
  const endingStart = !!def.ending && prev?.ending !== def.ending;
  const endingStop = !!def.ending && (last || next?.ending !== def.ending);
  let left = '';
  if (def.repeatStart || endingStart) {
    left =
      '<barline location="left">' +
      (def.repeatStart ? '<bar-style>heavy-light</bar-style>' : '') +
      (endingStart ? `<ending number="${endingNo}" type="start">${escapeXml(endingNo!)}.</ending>` : '') +
      (def.repeatStart ? '<repeat direction="forward"/>' : '') +
      '</barline>';
  }
  let right = '';
  if (def.repeatEnd || endingStop || last) {
    const style = def.repeatEnd || last ? '<bar-style>light-heavy</bar-style>' : '';
    const ending = endingStop ? `<ending number="${endingNo}" type="${def.repeatEnd ? 'stop' : 'discontinue'}"/>` : '';
    const repeat = def.repeatEnd ? `<repeat direction="backward"${def.repeatEnd !== 2 ? ` times="${def.repeatEnd}"` : ''}/>` : '';
    right = `<barline location="right">${style}${ending}${repeat}</barline>`;
  }
  return { left, right };
}

const ARTICULATION_XML: Partial<Record<Mark, string>> = {
  accent: '<accent/>',
  staccato: '<staccato/>',
  tenuto: '<tenuto/>',
  marcato: '<strong-accent type="up"/>',
};

function tupletXml(pc: Piece): { mod: string; nots: string[] } {
  if (!pc.tuplet) return { mod: '', nots: [] };
  const t = pc.tuplet;
  const unit = div(t.duration, [t.normal, 1]);
  const uw = rationalToWritten(unit);
  const normalType = uw ? `<normal-type>${TYPE_NAMES[uw.denominator]}</normal-type>${'<normal-dot/>'.repeat(uw.dots)}` : '';
  const mod = `<time-modification><actual-notes>${t.actual}</actual-notes><normal-notes>${t.normal}</normal-notes>${normalType}</time-modification>`;
  const nots: string[] = [];
  if (pc.tupletStart) nots.push(`<tuplet type="start" bracket="yes"${t.actual === 3 && t.normal === 2 ? '' : ' show-number="actual"'}/>`);
  if (pc.tupletStop) nots.push('<tuplet type="stop"/>');
  return { mod, nots };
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
  if (pc.kind === 'forward') {
    w(`      <forward><duration>${dur}</duration>${voice}${staff}</forward>`);
    return;
  }
  if (pc.kind === 'measureRest') {
    w(`      <note><rest measure="yes"/><duration>${dur}</duration>${voice}${staff}</note>`);
    return;
  }
  const tx = tupletXml(pc);
  if (pc.kind === 'rest') {
    const nots = tx.nots.length > 0 ? `<notations>${tx.nots.join('')}</notations>` : '';
    w(
      `      <note><rest/><duration>${dur}</duration>${voice}<type>${TYPE_NAMES[pc.written!.denominator]}</type>${'<dot/>'.repeat(pc.written!.dots)}${tx.mod}${staff}${nots}</note>`,
    );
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
    parts.push(tx.mod);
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
      nots.push(...tx.nots);
      // 記号：発音の記号は最初の断片、フェルマータ・ブレスは最後の断片
      const marks = (ev.marks ?? []) as readonly Mark[];
      const arts: string[] = [];
      if (pc.firstOfEvent) for (const mk of marks) if (ARTICULATION_XML[mk]) arts.push(ARTICULATION_XML[mk]!);
      if (pc.lastOfEvent && marks.includes('breath')) arts.push('<breath-mark/>');
      if (pc.lastOfEvent && marks.includes('caesura')) arts.push('<caesura/>');
      if (pc.firstOfEvent && marks.includes('trill')) nots.push('<ornaments><trill-mark/></ornaments>');
      if (arts.length > 0) nots.push(`<articulations>${arts.join('')}</articulations>`);
      if (pc.lastOfEvent && marks.includes('fermata')) nots.push('<fermata type="upright"/>');
    }
    // アルペジオは和音の全構成音に付ける
    if (pc.firstOfEvent && notes.some((n) => n.marks?.includes('arpeggio'))) nots.push('<arpeggiate/>');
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
