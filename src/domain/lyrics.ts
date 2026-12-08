/**
 * 歌詞の歌唱単位への分割と、割当対象（発音する音）の列挙。純粋関数のみ。
 *
 * 分割の規則（一括入力・個別入力で共通）：
 * - 空白（全角空白を含む）で区切る。
 * - `_`（＿）はメリスマ（直前の音節を延ばす）、`*`（＊）は歌詞なしで1音進む。
 * - 末尾の `-` は英語などの音節の区切り（Glo- ry）。ハイフン自体は歌詞に含めない。
 * - 日本語（かな・漢字）は1文字＝1音。拗音（ゃゅょ・ァィゥ…）は前の文字とまとめる。
 *   促音・撥音・長音（っ ん ー）は既定で1音。まとめたいときは "かっ" のように引用符で囲む。
 * - 日本語の句読点・括弧（、。「」など）は捨てる。英字の句読点（, . ! ?）は歌詞に残す。
 * - "..." で囲んだ部分は分割しない（空白やハイフンも含められる）。
 */
import { lt } from './rational';
import type { Id, Lyric, NoteEvent, Project } from './types';

export type LyricUnit =
  | { readonly kind: 'syl'; readonly text: string; readonly hyphen: boolean }
  | { readonly kind: 'melisma' }
  | { readonly kind: 'skip' };

const SMALL_KANA = /[ぁぃぅぇぉゃゅょゎゕゖァィゥェォャュョヮヵヶㇰ-ㇿ]/;
const JA_CHAR = /[぀-ヿ㐀-䶿一-鿿豈-﫿々〆ヵヶー]/;
const JA_PUNCT = /[、。，．・「」『』（）〈〉《》【】〔〕！？　…‥〜～]/;

export class LyricSyntaxError extends Error {}

/** 歌詞の文字列を歌唱単位に分ける。 */
export function splitLyrics(src: string): LyricUnit[] {
  const out: LyricUnit[] = [];
  let i = 0;
  const s = src.replace(/\r\n?/g, '\n');
  while (i < s.length) {
    const c = s[i]!;
    if (/\s/.test(c) || c === '　') {
      i++;
      continue;
    }
    if (c === '"' || c === '“' || c === '”') {
      let j = i + 1;
      while (j < s.length && !['"', '“', '”'].includes(s[j]!)) j++;
      if (j >= s.length) throw new LyricSyntaxError('引用符が閉じていません');
      const text = s.slice(i + 1, j);
      j++;
      const hyphen = s[j] === '-';
      if (hyphen) j++;
      if (text.length > 0) out.push({ kind: 'syl', text, hyphen });
      i = j;
      continue;
    }
    let j = i;
    while (j < s.length && !/\s/.test(s[j]!) && s[j] !== '　' && s[j] !== '"') j++;
    pushToken(out, s.slice(i, j));
    i = j;
  }
  return out;
}

function pushToken(out: LyricUnit[], raw: string): void {
  if (raw === '_' || raw === '＿') return void out.push({ kind: 'melisma' });
  if (raw === '*' || raw === '＊') return void out.push({ kind: 'skip' });
  if (!JA_CHAR.test(raw)) {
    const hyphen = raw.length > 1 && (raw.endsWith('-') || raw.endsWith('－'));
    out.push({ kind: 'syl', text: hyphen ? raw.slice(0, -1) : raw, hyphen });
    return;
  }
  // 日本語を含む：かな・漢字は1文字ずつ、連続する英字はひとまとまり
  let latin = '';
  const flushLatin = () => {
    if (latin) out.push({ kind: 'syl', text: latin, hyphen: false });
    latin = '';
  };
  for (const ch of raw) {
    if (JA_PUNCT.test(ch)) {
      flushLatin();
      continue;
    }
    if (ch === '_' || ch === '＿') {
      flushLatin();
      out.push({ kind: 'melisma' });
      continue;
    }
    if (ch === '*' || ch === '＊') {
      flushLatin();
      out.push({ kind: 'skip' });
      continue;
    }
    if (JA_CHAR.test(ch)) {
      flushLatin();
      const prev = out[out.length - 1];
      if (SMALL_KANA.test(ch) && prev?.kind === 'syl' && !prev.hyphen && JA_CHAR.test(prev.text)) {
        out[out.length - 1] = { ...prev, text: prev.text + ch };
      } else out.push({ kind: 'syl', text: ch, hyphen: false });
      continue;
    }
    latin += ch;
  }
  flushLatin();
}

/** 歌詞の割当対象：レーンの音符を時刻順に（タイの継続音は除く。同時刻は先頭の1つ）。 */
export function singableNotes(p: Project, laneId: Id): NoteEvent[] {
  const tieTargets = new Set(p.ties.map((t) => t.to));
  const notes = Object.values(p.events)
    .filter((e): e is NoteEvent => e.kind === 'note' && e.laneId === laneId && !tieTargets.has(e.id))
    .sort((a, b) => (lt(a.onset, b.onset) ? -1 : lt(b.onset, a.onset) ? 1 : a.id < b.id ? -1 : 1));
  return notes.filter((n, i) => i === 0 || !(notes[i - 1]!.onset[0] === n.onset[0] && notes[i - 1]!.onset[1] === n.onset[1]));
}

/** 表示用：音ごとの歌詞（その番）。メリスマの継続音は extend=true。 */
export interface LyricCell {
  readonly text: string;
  /** 次の音節へハイフンで続く。 */
  readonly hyphen: boolean;
  /** メリスマの継続音（文字は持たない）。 */
  readonly extend: boolean;
}

export function lyricCells(p: Project, verse: number): Map<Id, LyricCell> {
  const m = new Map<Id, LyricCell>();
  for (const l of p.lyrics) {
    if (l.verse !== verse) continue;
    m.set(l.noteId, { text: l.text, hyphen: hyphenAfter(l), extend: false });
    for (const x of l.extendTo ?? []) if (!m.has(x)) m.set(x, { text: '', hyphen: false, extend: true });
  }
  return m;
}

export function hyphenAfter(l: Lyric): boolean {
  return l.syllabic === 'begin' || l.syllabic === 'middle';
}

/** 曲に使われている番号（少なくとも 1）。 */
export function versesInUse(p: Project): number[] {
  const v = new Set<number>([1, ...p.lyrics.map((l) => l.verse)]);
  return [...v].sort((a, b) => a - b);
}
