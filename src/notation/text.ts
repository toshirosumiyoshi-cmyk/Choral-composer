/**
 * テキスト記法 v1（仕様 §11）の読み込みと正規形での書き出し。
 *
 * 拡張（docs/spec-review.md A-7）：`~~` は「記譜上の区切りだけで、同じ1つの論理音」。
 * 読み込むと前後が1つのイベントにまとまる（小節をまたぐ音・タイで書く長さの往復用）。休符にも使える。
 * `~` は明示タイ（発音は持続するが、記譜上も2つの音として残す）。
 *
 * 未対応の記法（@span・@bar）は黙って捨てず、警告として返す。
 */
import { fifthsOfMajor, keyTonic } from '../domain/keys';
import { computeMeasures, type MeasureInfo } from '../domain/measures';
import { createProject, eventEnd, laneEvents, newId } from '../domain/project';
import { addLane } from '../commands/lanes';
import { decomposeDuration, rationalToWritten, writtenToRational } from '../domain/durations';
import { add, eq, gt, lt, max, min, rat, sub, ZERO, type Rational } from '../domain/rational';
import { midi, nearestPitch, pitchEquals, transposeOctave, type Alter, type Pitch, type Step } from '../domain/pitch';
import { toActualLength, toWrittenLength, tupletEnd } from '../domain/tuplets';
import { DYNAMICS, validateProject } from '../domain/validate';
import type {
  Direction,
  HarmonyEvent,
  Id,
  KeySignature,
  Lane,
  Lyric,
  Mark,
  MeasureDef,
  Meter,
  MusicEvent,
  NoteEvent,
  Project,
  SlurSpan,
  Syllabic,
  TieEdge,
  TupletGroup,
  WrittenDuration,
} from '../domain/types';

export interface NotationError {
  readonly line: number;
  readonly col: number;
  readonly message: string;
}

export class NotationParseError extends Error {
  constructor(public readonly errors: readonly NotationError[]) {
    super(errors.map((e) => `${e.line}行${e.col}列: ${e.message}`).join('\n'));
    this.name = 'NotationParseError';
  }
}

export interface ParseResult {
  readonly project: Project;
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------- 字句

const NAME_TABLE: [string, Step][] = (
  [
    ['Sol', 'G'],
    ['ファ', 'F'],
    ['ふぁ', 'F'],
    ['Do', 'C'],
    ['Re', 'D'],
    ['Mi', 'E'],
    ['Fa', 'F'],
    ['La', 'A'],
    ['Si', 'B'],
    ['ド', 'C'],
    ['レ', 'D'],
    ['ミ', 'E'],
    ['ソ', 'G'],
    ['ラ', 'A'],
    ['シ', 'B'],
    ['ど', 'C'],
    ['れ', 'D'],
    ['み', 'E'],
    ['そ', 'G'],
    ['ら', 'A'],
    ['し', 'B'],
  ] as [string, Step][]
).sort((a, b) => b[0].length - a[0].length);

const STEP_NAME: Record<Step, string> = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
const ACC_TEXT: Record<number, string> = { [-2]: 'bb', [-1]: 'b', 0: '', 1: '#', 2: '##' };

const MARK_NAMES: Record<string, Mark> = {
  accent: 'accent',
  stacc: 'staccato',
  staccato: 'staccato',
  tenuto: 'tenuto',
  marcato: 'marcato',
  fermata: 'fermata',
  breath: 'breath',
  caesura: 'caesura',
  trill: 'trill',
  arpeggio: 'arpeggio',
};
const MARK_TEXT: Record<Mark, string> = {
  accent: 'accent',
  staccato: 'stacc',
  tenuto: 'tenuto',
  marcato: 'marcato',
  fermata: 'fermata',
  breath: 'breath',
  caesura: 'caesura',
  trill: 'trill',
  arpeggio: 'arpeggio',
};

/** 音楽トークンの正規化（全角英数字・♯♭𝄪𝄫♮）。引用符の中は変えない。列位置は保つ。 */
export function normalizeMusic(s: string): string {
  let out = '';
  let inQuote = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '"' && s[i - 1] !== '\\') inQuote = !inQuote;
    if (inQuote) {
      out += ch;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0);
    else if (ch === '　') out += ' ';
    else if (ch === '♯') out += '#';
    else if (ch === '♭') out += 'b';
    else if (ch === '♮') out += 'n';
    else if (s.codePointAt(i) === 0x1d12a) {
      out += '##';
      i++;
    } else if (s.codePointAt(i) === 0x1d12b) {
      out += 'bb';
      i++;
    } else out += ch;
  }
  return out;
}

export function parseRationalText(t: string): Rational | null {
  let m = /^(\d+)\/(\d+)$/.exec(t);
  if (m) return Number(m[2]) > 0 ? rat(Number(m[1]), Number(m[2])) : null;
  m = /^(\d+)$/.exec(t);
  if (m) return rat(Number(m[1]));
  m = /^(\d+)\.(\d{1,4})$/.exec(t);
  if (m) return rat(Number(m[1]) * 10 ** m[2]!.length + Number(m[2]), 10 ** m[2]!.length);
  return null;
}

function parseKeyText(t: string): KeySignature | null {
  const m = /^(.+?)[\s-]+(major|minor)$/i.exec(t.trim());
  if (!m) return null;
  const n = normalizeMusic(m[1]!.trim());
  const name = NAME_TABLE.find(([x]) => n.toLowerCase().startsWith(x.toLowerCase()));
  if (!name) return null;
  const acc = n.slice(name[0].length);
  const alter = ({ '': 0, '#': 1, '##': 2, b: -1, bb: -2 } as Record<string, number>)[acc];
  if (alter === undefined) return null;
  const mode = m[2]!.toLowerCase() as 'major' | 'minor';
  let fifths: number;
  try {
    // 短調：同主長調の調号 - 3
    fifths = fifthsOfMajor(name[1], alter as Alter) - (mode === 'minor' ? 3 : 0);
  } catch {
    return null;
  }
  if (fifths < -7 || fifths > 7) return null;
  return { fifths, mode };
}

export function formatKeyText(k: KeySignature, sep = ' '): string {
  const t = keyTonic(k);
  return `${STEP_NAME[t.step]}${ACC_TEXT[t.alter]}${sep}${k.mode}`;
}

function parseMeterText(t: string): Meter | null {
  const m = /^(\d+)\/(\d+)$/.exec(t.trim());
  if (!m) return null;
  const beats = Number(m[1]);
  const beatType = Number(m[2]);
  if (beats < 1 || beats > 32 || ![1, 2, 4, 8, 16, 32].includes(beatType)) return null;
  return { beats, beatType: beatType as Meter['beatType'] };
}

// ---------------------------------------------------------------- 構文木

interface PitchTok {
  step: Step;
  alter: Alter;
  abs?: number;
  rel: number;
  col: number;
}

type Tie = '' | '~' | '~~';

type Item =
  | { kind: 'note'; pitches: PitchTok[]; chord: boolean; written: WrittenDuration | null; tie: Tie; marks: Mark[]; col: number }
  | { kind: 'rest'; blank: boolean; written: WrittenDuration | null; tie: Tie; col: number }
  | { kind: 'measureRest'; col: number }
  | { kind: 'tuplet'; actual: number; normal: number; items: Item[]; col: number };

class LineParser {
  i = 0;
  constructor(
    private readonly s: string,
    private readonly base: number,
    private readonly lineNo: number,
    private readonly errors: NotationError[],
  ) {}

  private err(msg: string, at = this.i): never {
    this.errors.push({ line: this.lineNo, col: this.base + at + 1, message: msg });
    throw new Error('parse');
  }

  private ws(): boolean {
    const st = this.i;
    while (this.i < this.s.length && /\s/.test(this.s[this.i]!)) this.i++;
    return this.i > st;
  }

  items(inTuplet: boolean): Item[] {
    const out: Item[] = [];
    this.ws();
    while (this.i < this.s.length) {
      if (inTuplet && this.s[this.i] === '}') return out;
      out.push(this.item(inTuplet));
      const sep = this.ws();
      if (this.i < this.s.length && !sep && !(inTuplet && this.s[this.i] === '}')) this.err(`区切りの空白がありません（「${this.s[this.i]}」）`);
    }
    if (inTuplet) this.err('連符の「}」がありません');
    return out;
  }

  private item(inTuplet: boolean): Item {
    const s = this.s;
    const col = this.base + this.i + 1;
    const c = s[this.i]!;
    if (c === '*') {
      this.i++;
      return { kind: 'measureRest', col };
    }
    if (/\d/.test(c)) {
      const a = this.int();
      if (s[this.i] !== ':') this.err('連符は「3:2{…}」の形で書きます');
      this.i++;
      const b = this.int();
      if (s[this.i] !== '{') this.err('連符は「3:2{…}」の形で書きます');
      if (inTuplet) this.err('入れ子の連符は未対応です');
      this.i++;
      const items = this.items(true);
      this.i++; // '}'
      if (items.length === 0) this.err('連符の中が空です');
      if (items.some((x) => x.kind === 'measureRest')) this.err('連符の中に * は書けません');
      return { kind: 'tuplet', actual: a, normal: b, items, col };
    }
    if (c === '[') {
      this.i++;
      const pitches: PitchTok[] = [];
      this.ws();
      while (s[this.i] !== ']') {
        if (this.i >= s.length) this.err('重音の「]」がありません');
        const p = this.pitch();
        if (p.abs === undefined) this.err('重音の各音には絶対オクターブ（@4 など）が必要です', p.col - this.base - 1);
        pitches.push(p);
        const sep = this.ws();
        if (!sep && s[this.i] !== ']') this.err('重音の音は空白で区切ります');
      }
      this.i++;
      if (pitches.length < 2) this.err('重音には2つ以上の音が必要です');
      const written = this.duration();
      const tie = this.tie();
      const marks = this.marks();
      return { kind: 'note', pitches, chord: true, written, tie, marks, col };
    }
    if (c === '?' || c === '休' || ((c === 'r' || c === 'R') && !/[eE]/.test(s[this.i + 1] ?? ''))) {
      this.i++;
      if (/[A-Za-z]/.test(s[this.i] ?? '')) this.err('休符は「r」「休」、空欄は「?」です');
      const written = this.duration();
      const tie = this.tie();
      if (tie === '~') this.err('休符にタイは付けられません（記譜上の区切りは ~~）');
      if (c === '?' && tie) this.err('空欄に ~ は付けられません');
      return { kind: 'rest', blank: c === '?', written, tie, col };
    }
    const p = this.pitch();
    const written = this.duration();
    const tie = this.tie();
    const marks = this.marks();
    return { kind: 'note', pitches: [p], chord: false, written, tie, marks, col };
  }

  private int(): number {
    const m = /^\d+/.exec(this.s.slice(this.i));
    if (!m) this.err('数字が必要です');
    this.i += m[0].length;
    return Number(m[0]);
  }

  private pitch(): PitchTok {
    const s = this.s;
    const col = this.base + this.i + 1;
    const name = NAME_TABLE.find(([n]) => s.slice(this.i, this.i + n.length).toLowerCase() === n.toLowerCase());
    if (!name) this.err(`音名として読めません（「${s.slice(this.i, this.i + 4)}」）`);
    this.i += name[0].length;
    let alter = 0;
    const rest = s.slice(this.i);
    if (rest.startsWith('##')) (alter = 2), (this.i += 2);
    else if (rest.startsWith('bb')) (alter = -2), (this.i += 2);
    else if (rest.startsWith('#')) (alter = 1), (this.i += 1);
    else if (rest.startsWith('b')) (alter = -1), (this.i += 1);
    else if (rest.startsWith('n')) this.i += 1;
    let abs: number | undefined;
    let rel = 0;
    if (s[this.i] === '@') {
      this.i++;
      if (!/\d/.test(s[this.i] ?? '')) this.err('「@」の後にオクターブの数字（0〜9）が必要です');
      abs = Number(s[this.i]);
      this.i++;
    } else {
      while (s[this.i] === "'") (rel += 1), this.i++;
      while (s[this.i] === ',') (rel -= 1), this.i++;
    }
    return { step: name[1], alter: alter as Alter, ...(abs !== undefined ? { abs } : {}), rel, col };
  }

  private duration(): WrittenDuration | null {
    if (this.s[this.i] !== ':') return null;
    this.i++;
    const m = /^(32|16|1|2|4|8)/.exec(this.s.slice(this.i));
    if (!m) this.err('音価は :1 :2 :4 :8 :16 :32 です');
    this.i += m[0].length;
    let dots = 0;
    while (this.s[this.i] === '.') (dots += 1), this.i++;
    if (dots > 2) this.err('付点は2つまでです');
    return { denominator: Number(m[1]) as WrittenDuration['denominator'], dots: dots as 0 | 1 | 2 };
  }

  private tie(): Tie {
    if (this.s.startsWith('~~', this.i)) return (this.i += 2), '~~';
    if (this.s[this.i] === '~') return (this.i += 1), '~';
    return '';
  }

  private marks(): Mark[] {
    const out: Mark[] = [];
    while (this.s[this.i] === '!') {
      this.i++;
      const m = /^[A-Za-z0-9_-]+/.exec(this.s.slice(this.i));
      if (!m) this.err('「!」の後に記号名が必要です');
      const mk = MARK_NAMES[m[0].toLowerCase()];
      if (!mk) this.err(`未対応の記号です: !${m[0]}`);
      this.i += m[0].length;
      if (!out.includes(mk)) out.push(mk);
    }
    return out;
  }
}

/** 歌詞行のトークン（JSON 引用符で保護できる）。 */
function lyricTokens(s: string): { text: string; quoted: boolean; hyphen: boolean }[] | string {
  const out: { text: string; quoted: boolean; hyphen: boolean }[] = [];
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i]!)) {
      i++;
      continue;
    }
    if (s[i] === '"') {
      let j = i + 1;
      while (j < s.length && !(s[j] === '"' && s[j - 1] !== '\\')) j++;
      if (j >= s.length) return '引用符が閉じていません';
      let text: string;
      try {
        text = JSON.parse(s.slice(i, j + 1)) as string;
      } catch {
        return '引用符の中身が JSON 文字列として読めません';
      }
      j++;
      const hyphen = s[j] === '-';
      if (hyphen) j++;
      out.push({ text, quoted: true, hyphen });
      i = j;
      continue;
    }
    let j = i;
    while (j < s.length && !/\s/.test(s[j]!)) j++;
    const raw = s.slice(i, j);
    const hyphen = raw.length > 1 && raw.endsWith('-');
    out.push({ text: hyphen ? raw.slice(0, -1) : raw, quoted: false, hyphen });
    i = j;
  }
  return out;
}

// ---------------------------------------------------------------- 読み込み

const LANE_IDS = ['S', 'A', 'T', 'B', 'PR', 'PL'];
/** 基本の声部 ID と追加声部（S.2〜S.4、PR.2 など）。 */
function isLaneIdText(id: string): boolean {
  return LANE_IDS.includes(id) || /^(S|A|T|B|PR|PL)\.[2-4]$/.test(id);
}

interface Ref {
  measure: number;
  lane: Id;
  index: number;
  line: number;
  col: number;
}

export function parseNotation(src: string): ParseResult {
  const errors: NotationError[] = [];
  const warnings: string[] = [];
  const lines = src.replace(/^﻿/, '').split(/\r?\n/);
  const header: Record<string, { value: string; line: number }> = {};
  type Block = { number: number; attrs: string; line: number; body: { text: string; line: number }[] };
  const blocks: Block[] = [];
  lines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    const t = raw.trim();
    if (t === '' || t.startsWith('//')) return;
    const mm = /^M\s+(\d+)(.*)$/.exec(t);
    if (mm) {
      blocks.push({ number: Number(mm[1]), attrs: mm[2]!.trim(), line: lineNo, body: [] });
      return;
    }
    if (blocks.length === 0) {
      const h = /^([A-Za-z]+)\s*:\s*(.*)$/.exec(t);
      if (!h) errors.push({ line: lineNo, col: 1, message: 'ヘッダーは「name: value」の形で書きます' });
      else header[h[1]!.toLowerCase()] = { value: h[2]!.trim(), line: lineNo };
      return;
    }
    blocks[blocks.length - 1]!.body.push({ text: raw, line: lineNo });
  });

  const str = (k: string): string | undefined => {
    const h = header[k];
    if (!h) return undefined;
    if (h.value.startsWith('"')) {
      try {
        return JSON.parse(h.value) as string;
      } catch {
        errors.push({ line: h.line, col: 1, message: `${k} の引用符が正しくありません` });
        return undefined;
      }
    }
    return h.value;
  };
  for (const k of Object.keys(header)) {
    if (!['title', 'composer', 'key', 'meter', 'tempo', 'parts'].includes(k))
      errors.push({ line: header[k]!.line, col: 1, message: `未対応のヘッダーです: ${k}` });
  }
  const key = header.key ? parseKeyText(normalizeMusic(header.key.value)) : { fifths: 0, mode: 'major' as const };
  if (!key) errors.push({ line: header.key!.line, col: 1, message: `調が読めません: ${header.key!.value}（例：Sol major、Fa# minor）` });
  const meter = header.meter ? parseMeterText(normalizeMusic(header.meter.value)) : { beats: 4, beatType: 4 as const };
  if (!meter) errors.push({ line: header.meter!.line, col: 1, message: `拍子が読めません: ${header.meter!.value}` });
  const tempo = header.tempo ? Number(normalizeMusic(header.tempo.value)) : 80;
  if (!Number.isInteger(tempo) || tempo < 20 || tempo > 400) errors.push({ line: header.tempo?.line ?? 1, col: 1, message: 'tempo は 20〜400 の整数です' });
  const partIds = header.parts ? normalizeMusic(header.parts.value).split(/\s+/).filter(Boolean) : ['S', 'A', 'T', 'B'];
  for (const id of partIds)
    if (!isLaneIdText(id))
      errors.push({ line: header.parts?.line ?? 1, col: 1, message: `未対応の声部IDです: ${id}（S A T B PR PL、追加声部は S.2〜S.4 / PR.2 など）` });
  if (blocks.length === 0) errors.push({ line: lines.length, col: 1, message: '小節（M 1 …）がありません' });
  if (errors.length > 0) throw new NotationParseError(errors);

  const piano = partIds.some((id) => id.startsWith('PR') || id.startsWith('PL'));
  let base = createProject({ title: str('title') ?? '無題', measures: blocks.length, piano });
  // 追加声部（divisi・独立 voice）：番号順に足す
  for (const id of [...partIds].filter((x) => x.includes('.')).sort()) {
    const root = id.split('.')[0]!;
    while (!base.lanes.some((l) => l.id === id)) {
      const r = addLane(base, root);
      if (!r.ok) {
        errors.push({ line: header.parts?.line ?? 1, col: 1, message: `${id}：${r.error.message}` });
        break;
      }
      base = r.project;
    }
  }
  if (errors.length > 0) throw new NotationParseError(errors);
  const lanesById = new Map<Id, Lane>(base.lanes.map((l) => [l.id, l]));

  // 小節定義
  const defs: MeasureDef[] = [];
  blocks.forEach((b, i) => {
    if (b.number !== i + 1) errors.push({ line: b.line, col: 1, message: `小節番号は1から連番にしてください（${i + 1} のはずが ${b.number}）` });
    let def: MeasureDef = i === 0 ? { meter: meter!, key: key! } : {};
    for (const a of b.attrs.split(/\s+/).filter(Boolean)) {
      const kv = /^(\w+)=(.+)$/.exec(a);
      if (!kv) {
        errors.push({ line: b.line, col: 1, message: `小節属性が読めません: ${a}` });
        continue;
      }
      const v = normalizeMusic(kv[2]!);
      if (kv[1] === 'meter') {
        const m = parseMeterText(v);
        if (!m) errors.push({ line: b.line, col: 1, message: `拍子が読めません: ${v}` });
        else def = { ...def, meter: m };
      } else if (kv[1] === 'key') {
        const k = parseKeyText(v.replace(/-/g, ' '));
        if (!k) errors.push({ line: b.line, col: 1, message: `調が読めません: ${v}（例：Sol-major）` });
        else def = { ...def, key: k };
      } else if (kv[1] === 'length') {
        const r = parseRationalText(v);
        if (!r || !gt(r, ZERO)) errors.push({ line: b.line, col: 1, message: `length が読めません: ${v}（四分音符=1、例 1/1）` });
        else def = { ...def, length: r };
      } else errors.push({ line: b.line, col: 1, message: `未対応の小節属性です: ${kv[1]}` });
    }
    defs.push(def);
  });
  if (errors.length > 0) throw new NotationParseError(errors);
  let project: Project = { ...base, metadata: { title: str('title') ?? '無題', composer: str('composer') ?? '' }, tempo, measures: defs };
  const measures = computeMeasures(project);

  const events: Record<Id, MusicEvent> = {};
  const tuplets: TupletGroup[] = [];
  const ties: TieEdge[] = [];
  const merges: { from: Id[]; to: Id[]; line: number; col: number }[] = [];
  const refs = new Map<string, (Id | null)[]>(); // "m/lane" → item index → 先頭イベント
  const sounding = new Map<string, Id[]>(); // "m/lane" → 発音（歌詞対象）
  const lastPitch = new Map<Id, Pitch>();
  const pendingTie = new Map<Id, { ids: Id[]; pitches: Pitch[]; kind: Tie; line: number; col: number; rest: boolean }>();
  const continuation = new Set<Id>();
  const lyricLines: { m: MeasureInfo; lane: Id; verse: number; text: string; line: number }[] = [];
  const eventLines: { m: MeasureInfo; text: string; line: number }[] = [];

  blocks.forEach((b, bi) => {
    const m = measures[bi]!;
    const mEnd = add(m.start, m.length);
    const seenLanes = new Set<Id>();
    for (const bl of b.body) {
      const raw = bl.text;
      const lead = raw.length - raw.trimStart().length;
      const t = raw.trim();
      const ly = /^L\.([A-Z]{1,2}(?:\.\d+)?)\.(\d+)\s*:(.*)$/.exec(t);
      if (ly) {
        lyricLines.push({ m, lane: ly[1]!, verse: Number(ly[2]), text: ly[3]!, line: bl.line });
        continue;
      }
      if (t.startsWith('@')) {
        eventLines.push({ m, text: normalizeMusic(t), line: bl.line });
        continue;
      }
      const ll = /^([A-Z]{1,2}(?:\.\d+)?)\s*:(.*)$/.exec(t);
      if (!ll) {
        errors.push({ line: bl.line, col: lead + 1, message: '行の種類が分かりません（声部行「S: …」、歌詞行「L.S.1: …」、イベント行「@…」）' });
        continue;
      }
      const laneId = ll[1]!;
      const lane = lanesById.get(laneId);
      if (!lane || !partIds.includes(laneId)) {
        errors.push({ line: bl.line, col: lead + 1, message: `parts にない声部です: ${laneId}` });
        continue;
      }
      if (seenLanes.has(laneId)) {
        errors.push({ line: bl.line, col: lead + 1, message: `第${m.number}小節に ${laneId} の行が2つあります` });
        continue;
      }
      seenLanes.add(laneId);
      const bodyStart = lead + t.indexOf(':') + 1;
      const body = normalizeMusic(t.slice(t.indexOf(':') + 1));
      const errCount = errors.length;
      let items: Item[];
      try {
        items = new LineParser(body, bodyStart, bl.line, errors).items(false);
      } catch {
        continue;
      }
      if (items.some((x) => x.kind === 'measureRest') && items.length > 1) {
        errors.push({ line: bl.line, col: bodyStart + 1, message: '「*」は小節内で唯一のトークンにしてください' });
        continue;
      }
      // 時間を割り当ててイベントを作る
      const key = `${m.number}/${laneId}`;
      const refList: (Id | null)[] = [];
      const soundList: Id[] = [];
      let cursor = m.start;
      const fail = (col: number, msg: string) => errors.push({ line: bl.line, col, message: msg });
      const place = (it: Item, scale: { actual: number; normal: number } | null, tp: TupletGroup | null, prevW: { w: WrittenDuration }) => {
        if (it.kind === 'measureRest') {
          const id = newId('r');
          events[id] = { id, laneId, onset: m.start, duration: m.length, kind: 'rest', measureRest: true };
          refList.push(id);
          cursor = mEnd;
          resolvePending(laneId, null, it.col, true);
          return;
        }
        if (it.kind === 'tuplet') return; // 呼び出し側で処理
        const w = it.written ?? prevW.w;
        prevW.w = w;
        let d = writtenToRational(w);
        if (scale) d = toActualLength(scale, d);
        const onset = cursor;
        cursor = add(cursor, d);
        const tIds = tp ? { tupletIds: [tp.id] } : {};
        if (it.kind === 'rest') {
          if (it.blank) {
            refList.push(null);
            resolvePending(laneId, null, it.col, true);
            return;
          }
          const id = newId('r');
          events[id] = { id, laneId, onset, duration: d, kind: 'rest', ...tIds };
          refList.push(id);
          resolvePending(laneId, [id], it.col, true, [], it.tie);
          return;
        }
        // 音符・重音
        const pitches: Pitch[] = [];
        for (const pt of it.pitches) {
          let p: Pitch;
          if (pt.abs !== undefined) p = { step: pt.step, alter: pt.alter, octave: pt.abs };
          else {
            const refP = lastPitch.get(laneId) ?? lane.referencePitch;
            p = nearestPitch(pt.step, pt.alter, refP);
            if (pt.rel !== 0) p = transposeOctave(p, pt.rel);
          }
          if (p.octave < 0 || p.octave > 9) fail(pt.col, 'オクターブが範囲外です');
          pitches.push(p);
        }
        lastPitch.set(laneId, it.chord ? pitches.reduce((a, b) => (midi(b) > midi(a) ? b : a)) : pitches[0]!);
        const group = it.chord ? newId('ch') : undefined;
        const ids = pitches.map((p) => {
          const id = newId('n');
          events[id] = {
            id,
            laneId,
            onset,
            duration: d,
            kind: 'note',
            pitch: p,
            ...(group ? { chordGroupId: group } : {}),
            ...(it.marks.length > 0 ? { marks: it.marks } : {}),
            ...tIds,
          };
          return id;
        });
        refList.push(ids[0]!);
        const isCont = resolvePending(laneId, ids, it.col, false, pitches, it.tie);
        if (!isCont) soundList.push(ids[0]!);
      };
      const resolvePending = (lane: Id, ids: Id[] | null, col: number, rest: boolean, pitches: Pitch[] = [], tie: Tie = ''): boolean => {
        const pend = pendingTie.get(lane);
        let cont = false;
        if (pend) {
          pendingTie.delete(lane);
          if (!ids) fail(col, `直前の ${pend.kind} の次が空欄・全小節休符です`);
          else if (pend.rest !== rest) fail(col, `${pend.kind} の前後は同じ種類（音符同士・休符同士）にしてください`);
          else if (rest) {
            merges.push({ from: pend.ids, to: ids, line: bl.line, col });
          } else {
            if (pend.pitches.length !== pitches.length || pend.pitches.some((p, k) => !pitchEquals(p, pitches[k]!)))
              fail(col, `${pend.kind} の次は同じ綴りの同じ音（重音は同じ音の組）にしてください`);
            else if (pend.kind === '~') pend.ids.forEach((f, k) => ties.push({ from: f, to: ids[k]! }));
            else merges.push({ from: pend.ids, to: ids, line: bl.line, col });
            cont = true;
            ids.forEach((x) => continuation.add(x));
          }
        }
        if (tie && ids) pendingTie.set(lane, { ids, pitches, kind: tie, line: bl.line, col, rest });
        return cont;
      };

      const prevW = { w: { denominator: 4, dots: 0 } as WrittenDuration };
      for (const it of items) {
        if (it.kind !== 'tuplet') {
          place(it, null, null, prevW);
          continue;
        }
        if (it.items[0]?.kind !== 'measureRest' && it.items[0] && 'written' in it.items[0] && !it.items[0].written)
          fail(it.items[0].col, '連符の最初の音には音価を書いてください');
        // 省略音価を含めた記譜長の合計
        let w2: Rational = ZERO;
        const tmpW = { w: prevW.w };
        for (const x of it.items) {
          if (x.kind === 'note' || x.kind === 'rest') {
            const ww = x.written ?? tmpW.w;
            tmpW.w = ww;
            w2 = add(w2, writtenToRational(ww));
          }
        }
        if (it.actual < 2 || it.normal < 1 || it.actual > 32 || it.normal > 32 || it.actual === it.normal) {
          fail(it.col, `連符の比率が不正です（${it.actual}:${it.normal}）`);
          continue;
        }
        const tp: TupletGroup = { id: newId('tp'), laneId, onset: cursor, duration: toActualLength(it, w2), actual: it.actual, normal: it.normal };
        tuplets.push(tp);
        const innerW = { w: prevW.w };
        for (const x of it.items) place(x, it, tp, innerW);
        if (!eq(cursor, tupletEnd(tp))) fail(it.col, '連符の長さの計算が合いません');
      }
      if (errors.length > errCount) continue;
      if (!eq(cursor, mEnd)) {
        const got = sub(cursor, m.start);
        errors.push({
          line: bl.line,
          col: bodyStart + 1,
          message: `第${m.number}小節 ${laneId} の長さが合いません（${got[0]}/${got[1]} 拍、小節は ${m.length[0]}/${m.length[1]} 拍。四分音符=1）`,
        });
      }
      refs.set(key, refList);
      sounding.set(key, soundList);
    }
    // 行がない声部：空欄。保留中のタイ・~~ は切れる
    for (const l of partIds) {
      if (!seenLanes.has(l)) {
        const pend = pendingTie.get(l);
        if (pend) {
          errors.push({ line: pend.line, col: pend.col, message: `${pend.kind} の次の音がありません（第${m.number}小節に ${l} の行がない）` });
          pendingTie.delete(l);
        }
        refs.set(`${m.number}/${l}`, []);
        sounding.set(`${m.number}/${l}`, []);
      }
    }
  });
  for (const [l, pend] of pendingTie) errors.push({ line: pend.line, col: pend.col, message: `${pend.kind} の次の音がありません（${l} の曲末）` });
  if (errors.length > 0) throw new NotationParseError(errors);

  // ~~：1つの論理音にまとめる
  const alias = new Map<Id, Id>();
  const res = (id: Id) => {
    let x = id;
    while (alias.has(x)) x = alias.get(x)!;
    return x;
  };
  for (const mg of merges) {
    mg.from.forEach((f0, k) => {
      const f = res(f0);
      const to = mg.to[k]!;
      const a = events[f]!;
      const b = events[to]!;
      if (a.tupletIds?.length || b.tupletIds?.length) {
        errors.push({ line: mg.line, col: mg.col, message: '~~ は連符の中では使えません（~ を使ってください）' });
        return;
      }
      const marks = [...new Set([...((a as NoteEvent).marks ?? []), ...((b as NoteEvent).marks ?? [])])];
      events[f] = { ...a, duration: add(a.duration, b.duration), ...(a.kind === 'note' && marks.length > 0 ? { marks } : {}) } as MusicEvent;
      delete events[to];
      alias.set(to, f);
    });
  }
  // 重音の ~~：グループ ID をそろえる必要はない（先頭側のグループが残る）
  const fixId = (id: Id) => res(id);
  const fixedTies = ties.map((t) => ({ from: fixId(t.from), to: fixId(t.to) }));

  // 歌詞
  const lyrics: Lyric[] = [];
  const lyricState = new Map<string, { last: Lyric | null; hyphen: boolean }>();
  lyricLines.sort((a, b) => a.m.number - b.m.number || a.line - b.line);
  for (const ll of lyricLines) {
    const lane = lanesById.get(ll.lane);
    if (!lane || !partIds.includes(ll.lane)) {
      errors.push({ line: ll.line, col: 1, message: `parts にない声部の歌詞です: ${ll.lane}` });
      continue;
    }
    if (!lane.lyrics) {
      errors.push({ line: ll.line, col: 1, message: `${ll.lane} には歌詞を付けられません` });
      continue;
    }
    if (ll.verse < 1) {
      errors.push({ line: ll.line, col: 1, message: '歌詞の番号は1以上です' });
      continue;
    }
    const toks = lyricTokens(ll.text);
    if (typeof toks === 'string') {
      errors.push({ line: ll.line, col: 1, message: toks });
      continue;
    }
    const notes = (sounding.get(`${ll.m.number}/${ll.lane}`) ?? []).map(res);
    if (toks.length !== notes.length) {
      errors.push({ line: ll.line, col: 1, message: `第${ll.m.number}小節 ${ll.lane} ${ll.verse}番：歌詞が${toks.length}個、発音が${notes.length}個で一致しません` });
      continue;
    }
    const sk = `${ll.lane}#${ll.verse}`;
    const st = lyricState.get(sk) ?? { last: null, hyphen: false };
    toks.forEach((tk, k) => {
      const noteId = notes[k]!;
      if (!tk.quoted && tk.text === '_') {
        if (!st.last) {
          errors.push({ line: ll.line, col: 1, message: '「_」の前に音節がありません' });
          return;
        }
        const idx = lyrics.indexOf(st.last);
        const upd: Lyric = { ...st.last, extendTo: [...(st.last.extendTo ?? []), noteId] };
        lyrics[idx] = upd;
        st.last = upd;
        return;
      }
      if (!tk.quoted && tk.text === '*') {
        st.last = null;
        st.hyphen = false;
        return;
      }
      const syllabic: Syllabic = st.hyphen ? (tk.hyphen ? 'middle' : 'end') : tk.hyphen ? 'begin' : 'single';
      const l: Lyric = { verse: ll.verse, noteId, text: tk.text, syllabic };
      lyrics.push(l);
      st.last = l;
      st.hyphen = tk.hyphen;
    });
    lyricState.set(sk, st);
  }

  // イベント行
  const directions: Direction[] = [];
  const harmonies: HarmonyEvent[] = [];
  const slurs: SlurSpan[] = [];
  const parseRef = (t: string, line: number): Ref | null => {
    const m = /^(\d+)\/([A-Z]{1,2}(?:\.\d+)?)\/(\d+)$/.exec(t);
    if (!m) {
      errors.push({ line, col: 1, message: `音符参照が読めません: ${t}（例 1/S/3）` });
      return null;
    }
    return { measure: Number(m[1]), lane: m[2]!, index: Number(m[3]), line, col: 1 };
  };
  const refEvent = (r: Ref): Id | null => {
    const list = refs.get(`${r.measure}/${r.lane}`);
    const id = list?.[r.index - 1];
    if (!id) {
      errors.push({ line: r.line, col: 1, message: `参照先に音がありません: ${r.measure}/${r.lane}/${r.index}` });
      return null;
    }
    return res(id);
  };
  const quoted = (s: string, line: number): string | null => {
    const t = s.trim();
    if (!t.startsWith('"')) return t;
    try {
      return JSON.parse(t) as string;
    } catch {
      errors.push({ line, col: 1, message: '引用符が正しくありません' });
      return null;
    }
  };
  const measureDefs = [...project.measures];
  for (const ev of eventLines) {
    const parts = /^@(\w+)\s*(.*)$/.exec(ev.text);
    if (!parts) {
      errors.push({ line: ev.line, col: 1, message: 'イベント行が読めません' });
      continue;
    }
    const kind = parts[1]!;
    const rest = parts[2]!;
    if (kind === 'at') {
      const m = /^(\S+)\s+(\S+)\s+(\w+)\s*(.*)$/.exec(rest);
      if (!m) {
        errors.push({ line: ev.line, col: 1, message: '@at は「@at 位置 対象 種類 値」です' });
        continue;
      }
      const off = parseRationalText(m[1]!);
      if (!off || !lt(off, ev.m.length)) {
        errors.push({ line: ev.line, col: 1, message: `位置が小節の外です: ${m[1]}` });
        continue;
      }
      const target = m[2]!;
      if (target !== 'all' && !partIds.includes(target)) {
        errors.push({ line: ev.line, col: 1, message: `対象が読めません: ${target}` });
        continue;
      }
      const time = add(ev.m.start, off);
      const val = m[4]!.trim();
      const idx = ev.m.number - 1;
      if (m[3] === 'dynamic') {
        if (!DYNAMICS.includes(val)) errors.push({ line: ev.line, col: 1, message: `未対応の強弱です: ${val}` });
        else directions.push({ id: newId('d'), time, target, kind: 'dynamic', value: val });
      } else if (m[3] === 'harmony') {
        const label = quoted(val, ev.line);
        if (label) harmonies.push({ id: newId('h'), time, label });
      } else if (m[3] === 'words') {
        const text = quoted(val, ev.line);
        if (text) directions.push({ id: newId('d'), time, target, kind: 'words', value: text });
      } else if (m[3] === 'segno' || m[3] === 'coda') {
        directions.push({ id: newId('d'), time, target, kind: m[3], value: '' });
      } else if (m[3] === 'rehearsal' || m[3] === 'tempo') {
        if (!eq(off, ZERO)) {
          errors.push({ line: ev.line, col: 1, message: `${m[3]} は小節の先頭（位置 0）に限ります` });
          continue;
        }
        if (m[3] === 'rehearsal') {
          const label = quoted(val, ev.line);
          if (label) measureDefs[idx] = { ...measureDefs[idx]!, rehearsal: label };
        } else {
          const bpm = Number(val);
          if (!Number.isInteger(bpm) || bpm < 20 || bpm > 400) errors.push({ line: ev.line, col: 1, message: 'テンポは 20〜400 の整数です' });
          else measureDefs[idx] = { ...measureDefs[idx]!, tempo: bpm };
        }
      } else errors.push({ line: ev.line, col: 1, message: `未対応の @at の種類です: ${m[3]}` });
    } else if (kind === 'slur' || kind === 'tie') {
      const rs = rest.trim().split(/\s+/);
      if (rs.length !== 2) {
        errors.push({ line: ev.line, col: 1, message: `@${kind} には参照が2つ必要です` });
        continue;
      }
      const a = parseRef(rs[0]!, ev.line);
      const b = parseRef(rs[1]!, ev.line);
      if (!a || !b) continue;
      const ia = refEvent(a);
      const ib = refEvent(b);
      if (!ia || !ib) continue;
      if (kind === 'slur') slurs.push({ id: newId('sl'), start: ia, end: ib });
      else fixedTies.push({ from: ia, to: ib });
    } else if (kind === 'span') {
      // @span 開始 終了 対象 種類。終了は小節内の位置、または「m小節番号+位置」で後の小節（拡張 A-8）
      const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(\w+)\s*$/.exec(rest);
      if (!m) {
        errors.push({ line: ev.line, col: 1, message: '@span は「@span 開始 終了 対象 種類」です' });
        continue;
      }
      const off = parseRationalText(m[1]!);
      if (!off || !lt(off, ev.m.length)) {
        errors.push({ line: ev.line, col: 1, message: `開始位置が小節の外です: ${m[1]}` });
        continue;
      }
      const em = /^m(\d+)\+(.+)$/.exec(m[2]!);
      let endTime: Rational | null = null;
      if (em) {
        const target = measures[Number(em[1]) - 1];
        const eo = parseRationalText(em[2]!);
        if (target && eo && !gt(eo, target.length)) endTime = add(target.start, eo);
      } else {
        const eo = parseRationalText(m[2]!);
        if (eo && !gt(eo, ev.m.length)) endTime = add(ev.m.start, eo);
      }
      const time = add(ev.m.start, off);
      if (!endTime || !gt(endTime, time)) {
        errors.push({ line: ev.line, col: 1, message: `終了位置が読めません: ${m[2]}（小節内の位置、または m5+0 のように小節番号+位置）` });
        continue;
      }
      const target = m[3]!;
      if (target !== 'all' && !partIds.includes(target)) {
        errors.push({ line: ev.line, col: 1, message: `対象が読めません: ${target}` });
        continue;
      }
      const k = m[4]!;
      if (k === 'crescendo' || k === 'diminuendo' || k === 'cresc' || k === 'dim') {
        directions.push({ id: newId('d'), time, end: endTime, target, kind: 'wedge', value: k.startsWith('c') ? 'crescendo' : 'diminuendo' });
      } else if (k === 'pedal') {
        directions.push({ id: newId('d'), time, end: endTime, target, kind: 'pedal', value: '' });
      } else warnings.push(`${ev.line}行：@span ${k} は未対応のため読み込みませんでした（crescendo / diminuendo / pedal）`);
    } else if (kind === 'bar') {
      const idx = ev.m.number - 1;
      const toks = rest.trim().split(/\s+/);
      if (toks[0] === 'left' && toks[1] === 'repeat-start' && toks.length === 2) measureDefs[idx] = { ...measureDefs[idx]!, repeatStart: true };
      else if (toks[0] === 'right' && toks[1] === 'repeat-end' && toks.length <= 3) {
        const n = toks[2] ? Number(toks[2]) : 2;
        if (!Number.isInteger(n) || n < 2 || n > 10) errors.push({ line: ev.line, col: 1, message: '反復回数は 2〜10 です' });
        else measureDefs[idx] = { ...measureDefs[idx]!, repeatEnd: n };
      } else if (toks[0] === 'ending' && toks.length === 2 && /^[1-9](,[1-9])*$/.test(toks[1]!.replace(/"/g, ''))) {
        measureDefs[idx] = { ...measureDefs[idx]!, ending: toks[1]!.replace(/"/g, '') };
      } else errors.push({ line: ev.line, col: 1, message: '@bar は「left repeat-start」「right repeat-end 2」「ending 1」のいずれかです' });
    } else errors.push({ line: ev.line, col: 1, message: `未対応のイベント行です: @${kind}` });
  }
  if (errors.length > 0) throw new NotationParseError(errors);

  project = {
    ...project,
    measures: measureDefs,
    events,
    ties: fixedTies,
    slurs,
    lyrics,
    tuplets,
    harmonies: harmonies.sort((a, b) => (lt(a.time, b.time) ? -1 : 1)),
    directions,
  };
  const issues = validateProject(project).filter((i) => i.severity === 'error');
  if (issues.length > 0) throw new NotationParseError(issues.map((i) => ({ line: 0, col: 0, message: i.message })));
  return { project, warnings };
}

// ---------------------------------------------------------------- 書き出し

export interface SerializeResult {
  readonly text: string;
  readonly warnings: readonly string[];
}

function pitchText(p: Pitch): string {
  return `${STEP_NAME[p.step]}${ACC_TEXT[p.alter]}@${p.octave}`;
}

function durText(w: WrittenDuration): string {
  return `:${w.denominator}${'.'.repeat(w.dots)}`;
}

function notateLen(d: Rational): WrittenDuration[] | null {
  const single = rationalToWritten(d);
  return single ? [single] : decomposeDuration(d);
}

function lyricText(l: Lyric): string {
  const hy = l.syllabic === 'begin' || l.syllabic === 'middle' ? '-' : '';
  const needQuote = /\s/.test(l.text) || l.text === '_' || l.text === '*' || l.text.endsWith('-') || l.text.startsWith('"') || l.text === '';
  return (needQuote ? JSON.stringify(l.text) : l.text) + hy;
}

/** 正規形（固定ド・絶対オクターブ・明示音価）で書き出す。 */
export function serializeNotation(p: Project): SerializeResult {
  const warnings: string[] = [];
  const measures = computeMeasures(p);
  const first = measures[0]!;
  const out: string[] = [];
  out.push(`title: ${JSON.stringify(p.metadata.title)}`);
  if (p.metadata.composer) out.push(`composer: ${JSON.stringify(p.metadata.composer)}`);
  out.push(`key: ${formatKeyText(first.key)}`);
  out.push(`meter: ${first.meter.beats}/${first.meter.beatType}`);
  out.push(`tempo: ${p.tempo}`);
  out.push(`parts: ${p.lanes.map((l) => l.id).join(' ')}`);
  const unsupportedLane = p.lanes.filter((l) => !isLaneIdText(l.id));
  if (unsupportedLane.length > 0) warnings.push(`テキスト記法 v1 で書けない声部があります: ${unsupportedLane.map((l) => l.id).join(' ')}`);

  const tiedFrom = new Map<Id, Id>();
  const tiedTo = new Set<Id>();
  for (const t of p.ties) {
    tiedFrom.set(t.from, t.to);
    tiedTo.add(t.to);
  }
  // 各イベントの参照（開始小節・レーン・項目番号）
  const refOf = new Map<Id, string>();
  const laneLines = new Map<string, string>(); // "mi/lane" → text
  const soundingIn = new Map<string, NoteEvent[]>();

  for (const lane of p.lanes) {
    const evs = laneEvents(p, lane.id);
    const laneTuplets = p.tuplets.filter((t) => t.laneId === lane.id);
    if (evs.length === 0 && laneTuplets.length === 0) continue;
    measures.forEach((m, mi) => {
      const mEnd = add(m.start, m.length);
      const tokens: string[] = [];
      let index = 0;
      const inM = evs.filter((e) => lt(e.onset, mEnd) && gt(eventEnd(e), m.start));
      const mTuplets = laneTuplets.filter((t) => lt(t.onset, mEnd) && gt(tupletEnd(t), m.start));
      const sounding: NoteEvent[] = [];
      // 重音グループ
      const groups: MusicEvent[][] = [];
      for (const e of inM) {
        const last = groups[groups.length - 1];
        const h = last?.[0];
        if (h && e.kind === 'note' && h.kind === 'note' && e.chordGroupId && e.chordGroupId === h.chordGroupId && eq(e.onset, h.onset)) last!.push(e);
        else groups.push([e]);
      }
      if (groups.length === 1 && mTuplets.length === 0) {
        const e = groups[0]![0]!;
        if (e.kind === 'rest' && eq(e.onset, m.start) && eq(e.duration, m.length)) {
          index++;
          refOf.set(e.id, `${mi + 1}/${lane.id}/${index}`);
          laneLines.set(`${mi}/${lane.id}`, `${lane.id}: *`);
          soundingIn.set(`${mi}/${lane.id}`, []);
          return;
        }
      }
      const blankTokens = (from: Rational, to: Rational, tp: TupletGroup | null): string[] => {
        const ws = tp ? notateLen(toWrittenLength(tp, sub(to, from))) : notateLen(sub(to, from));
        if (!ws) {
          warnings.push(`第${mi + 1}小節 ${lane.id}：空欄の長さを書けません`);
          return [];
        }
        index += ws.length;
        return ws.map((w) => `?${durText(w)}`);
      };
      const groupTokens = (g: MusicEvent[], tp: TupletGroup | null): string[] => {
        const e = g[0]!;
        const segStart = max(e.onset, m.start);
        const segEnd = min(eventEnd(e), mEnd);
        const ws = tp ? notateLen(toWrittenLength(tp, sub(segEnd, segStart))) : notateLen(sub(segEnd, segStart));
        if (!ws) {
          warnings.push(`第${mi + 1}小節 ${lane.id}：記譜できない長さの音があります`);
          return [];
        }
        const startsHere = eq(segStart, e.onset);
        const endsHere = eq(segEnd, eventEnd(e));
        if (startsHere) {
          refOf.set(e.id, `${mi + 1}/${lane.id}/${index + 1}`);
          if (e.kind === 'note' && !tiedTo.has(e.id)) sounding.push(e);
        }
        const toks: string[] = [];
        ws.forEach((w, k) => {
          index++;
          const lastPiece = k === ws.length - 1;
          let s: string;
          if (e.kind === 'rest') s = `r${durText(w)}`;
          else if (g.length > 1) s = `[${(g as NoteEvent[]).map((n) => pitchText(n.pitch)).join(' ')}]${durText(w)}`;
          else s = `${pitchText(e.pitch)}${durText(w)}`;
          if (!lastPiece || !endsHere) s += '~~';
          else if (e.kind === 'note') {
            const tiedAll = g.every((n) => tiedFrom.has(n.id));
            const tiedSome = g.some((n) => tiedFrom.has(n.id));
            if (tiedAll) s += '~';
            else if (tiedSome) warnings.push(`第${mi + 1}小節 ${lane.id}：重音の一部だけのタイはテキスト記法 v1 で書けません（省略）`);
          }
          if (k === 0 && startsHere && e.kind === 'note' && e.marks?.length) s += e.marks.map((mk) => `!${MARK_TEXT[mk]}`).join('');
          toks.push(s);
        });
        return toks;
      };
      let cursor = m.start;
      let gi = 0;
      const outside = (g: MusicEvent[]) => !g[0]!.tupletIds?.length;
      while (lt(cursor, mEnd)) {
        const tp = mTuplets.find((t) => eq(t.onset, cursor));
        if (tp) {
          const inner: string[] = [];
          let c = tp.onset;
          const members = groups.filter((g) => g[0]!.tupletIds?.[0] === tp.id);
          for (const g of members) {
            if (lt(c, g[0]!.onset)) inner.push(...blankTokens(c, g[0]!.onset, tp));
            inner.push(...groupTokens(g, tp));
            c = eventEnd(g[0]!);
          }
          if (lt(c, tupletEnd(tp))) inner.push(...blankTokens(c, tupletEnd(tp), tp));
          tokens.push(`${tp.actual}:${tp.normal}{${inner.join(' ')}}`);
          cursor = tupletEnd(tp);
          while (gi < groups.length && !outside(groups[gi]!)) gi++;
          continue;
        }
        while (gi < groups.length && !outside(groups[gi]!)) gi++;
        const g = groups[gi];
        const nextT = mTuplets.map((t) => t.onset).filter((s) => gt(s, cursor)).sort((a, b) => (lt(a, b) ? -1 : 1))[0];
        const gStart = g ? max(g[0]!.onset, m.start) : undefined;
        const stop = [gStart, nextT, mEnd].filter((x): x is Rational => !!x).reduce((a, b) => (lt(a, b) ? a : b));
        if (lt(cursor, stop)) {
          tokens.push(...blankTokens(cursor, stop, null));
          cursor = stop;
          continue;
        }
        if (g && eq(cursor, gStart!)) {
          tokens.push(...groupTokens(g, null));
          cursor = min(eventEnd(g[0]!), mEnd);
          gi++;
          continue;
        }
        warnings.push(`第${mi + 1}小節 ${lane.id}：書き出せない配置があります`);
        break;
      }
      laneLines.set(`${mi}/${lane.id}`, `${lane.id}: ${tokens.join(' ')}`);
      soundingIn.set(`${mi}/${lane.id}`, sounding);
    });
  }

  // 歌詞（番ごと）
  const lyricOf = new Map<string, Lyric>();
  const extendOf = new Map<string, true>();
  for (const l of p.lyrics) {
    lyricOf.set(`${l.noteId}#${l.verse}`, l);
    for (const x of l.extendTo ?? []) extendOf.set(`${x}#${l.verse}`, true);
  }
  const verses = [...new Set(p.lyrics.map((l) => l.verse))].sort((a, b) => a - b);

  measures.forEach((m, mi) => {
    out.push('');
    const attrs: string[] = [];
    const def = p.measures[mi]!;
    if (mi > 0 && def.meter) attrs.push(`meter=${def.meter.beats}/${def.meter.beatType}`);
    if (mi > 0 && def.key) attrs.push(`key=${formatKeyText(def.key, '-')}`);
    if (def.length) attrs.push(`length=${def.length[0]}${def.length[1] !== 1 ? `/${def.length[1]}` : ''}`);
    out.push(`M ${mi + 1}${attrs.length ? ' ' + attrs.join(' ') : ''}`);
    for (const lane of p.lanes) {
      const line = laneLines.get(`${mi}/${lane.id}`);
      if (line) out.push(line);
    }
    for (const lane of p.lanes) {
      if (!lane.lyrics) continue;
      const notes = soundingIn.get(`${mi}/${lane.id}`) ?? [];
      for (const v of verses) {
        const toks = notes.map((n) => {
          const l = lyricOf.get(`${n.id}#${v}`);
          if (l) return lyricText(l);
          return extendOf.has(`${n.id}#${v}`) ? '_' : '*';
        });
        if (toks.some((t) => t !== '*')) out.push(`L.${lane.id}.${v}: ${toks.join(' ')}`);
      }
    }
    const mEnd = add(m.start, m.length);
    const inM = (t: Rational) => !lt(t, m.start) && lt(t, mEnd);
    const off = (t: Rational) => {
      const o = sub(t, m.start);
      return o[1] === 1 ? String(o[0]) : `${o[0]}/${o[1]}`;
    };
    if (m.rehearsal) out.push(`@at 0 all rehearsal ${JSON.stringify(m.rehearsal)}`);
    if (m.tempo !== undefined) out.push(`@at 0 all tempo ${m.tempo}`);
    const mdef = p.measures[mi] ?? {};
    if (mdef.repeatStart) out.push('@bar left repeat-start');
    if (mdef.repeatEnd) out.push(`@bar right repeat-end ${mdef.repeatEnd}`);
    if (mdef.ending) out.push(`@bar ending ${mdef.ending}`);
    // 範囲の終わり：同じ小節なら位置、後の小節なら m番号+位置
    const endText = (t: Rational) => {
      if (!gt(t, mEnd)) return off(t);
      const em = measures.find((x) => lt(x.start, t) && !gt(t, add(x.start, x.length)))!;
      const o = sub(t, em.start);
      return `m${em.number}+${o[1] === 1 ? o[0] : `${o[0]}/${o[1]}`}`;
    };
    for (const d of p.directions.filter((x) => inM(x.time))) {
      if (d.kind === 'dynamic') out.push(`@at ${off(d.time)} ${d.target} dynamic ${d.value}`);
      else if (d.kind === 'words') out.push(`@at ${off(d.time)} ${d.target} words ${JSON.stringify(d.value)}`);
      else if (d.kind === 'segno' || d.kind === 'coda') out.push(`@at ${off(d.time)} ${d.target} ${d.kind}`);
      else if (d.kind === 'wedge') out.push(`@span ${off(d.time)} ${endText(d.end!)} ${d.target} ${d.value}`);
      else if (d.kind === 'pedal') out.push(`@span ${off(d.time)} ${endText(d.end!)} ${d.target} pedal`);
    }
    for (const h of p.harmonies.filter((x) => inM(x.time))) out.push(`@at ${off(h.time)} all harmony ${JSON.stringify(h.label)}`);
    for (const s of p.slurs) {
      const a = p.events[s.start];
      if (!a || !inM(a.onset)) continue;
      const ra = refOf.get(s.start);
      const rb = refOf.get(s.end);
      if (ra && rb) out.push(`@slur ${ra} ${rb}`);
      else warnings.push('スラーの参照を作れませんでした');
    }
  });
  return { text: out.join('\n') + '\n', warnings };
}
