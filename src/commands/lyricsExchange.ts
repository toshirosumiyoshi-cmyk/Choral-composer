/**
 * 外部 AI（ChatGPT / Claude など）との歌詞作業用 JSON（仕様 §10.3）。
 * - 依頼 JSON：音符ID・音高・位置・長さ・タイ・既存歌詞と原文を渡す。
 * - 結果 JSON：音符ID・番・歌詞・音節区分・メリスマ継続先だけを受け取る。
 * - 取り込みは厳格に検査し、1つでも問題があれば何も変えない（トランザクション）。
 *   未知ID・重複・古い revision・休符やタイ継続音への割当・不正なメリスマは拒否。
 */
import { relinkSyllabic } from './lyrics';
import { singableNotes } from '../domain/lyrics';
import { computeMeasures, measureAt } from '../domain/measures';
import { formatSpn } from '../domain/pitch';
import { sub } from '../domain/rational';
import type { Id, Lyric, Project, Syllabic } from '../domain/types';
import { fail, type CommandResult } from './result';

export const REQUEST_FORMAT = 'choral-composer-lyrics-request';
export const RESULT_FORMAT = 'choral-composer-lyrics-result';
export const EXCHANGE_VERSION = 1;

export interface LyricsRequestNote {
  readonly id: Id;
  readonly pitch: string;
  readonly measure: number;
  /** 小節頭からの位置（四分音符単位、"3/2" 形式）。 */
  readonly offset: string;
  /** 長さ（四分音符単位）。タイでつながる続きの長さを含む。 */
  readonly length: string;
  readonly existing?: string;
}

export interface LyricsRequest {
  readonly format: typeof REQUEST_FORMAT;
  readonly schemaVersion: number;
  readonly projectRevision: number;
  readonly language: string;
  readonly verse: number;
  readonly sourceText: string;
  readonly instructions: string;
  readonly lanes: readonly { readonly laneId: Id; readonly name: string; readonly notes: readonly LyricsRequestNote[] }[];
  readonly resultExample: LyricsResult;
}

export interface LyricsResultItem {
  readonly noteId: Id;
  readonly text: string;
  readonly syllabic: Syllabic;
  readonly extendTo?: readonly Id[];
}

export interface LyricsResult {
  readonly format: typeof RESULT_FORMAT;
  readonly schemaVersion: number;
  readonly projectRevision: number;
  readonly verse: number;
  readonly assignments: readonly LyricsResultItem[];
}

const fmt = (r: readonly [number, number]) => (r[1] === 1 ? String(r[0]) : `${r[0]}/${r[1]}`);

const INSTRUCTIONS_JA = [
  'あなたは合唱曲の歌詞割り当てを手伝います。sourceText の歌詞を、lanes の各声部の notes（発音する音。休符・タイの続きは含まれていません）に順に割り当ててください。',
  '出力は resultExample と同じ形の JSON だけにしてください（説明文やコードブロックの記号は不要）。',
  'format・schemaVersion・projectRevision・verse は依頼の値をそのまま写してください。',
  'assignments の各要素：noteId は notes の id のどれか。text は1音で歌う文字（日本語は原則1モーラ、拗音はまとめる。英語は音節でハイフンを含めない）。',
  'syllabic は single（1語1音節）/ begin / middle / end（英語の語の音節位置）。日本語は single。',
  '1つの音節を複数の音で歌う（メリスマ）ときは、最初の音にだけ text を書き、続く音の id を extendTo に並べてください（続く音には別の要素を作らない）。',
  '音高・リズム・音符の追加削除はできません。notes にない id は使わないでください。歌詞を付けない音は assignments に含めないでください。',
].join('\n');

/** 依頼 JSON を作る。 */
export function buildLyricsRequest(p: Project, opts: { laneIds: readonly Id[]; verse: number; language: string; sourceText: string }): LyricsRequest {
  const measures = computeMeasures(p);
  const tieNext = new Map(p.ties.map((t) => [t.from, t.to]));
  const lanes = opts.laneIds
    .map((id) => p.lanes.find((l) => l.id === id))
    .filter((l): l is NonNullable<typeof l> => !!l && l.lyrics)
    .map((lane) => ({
      laneId: lane.id,
      name: lane.name,
      notes: singableNotes(p, lane.id).map((n) => {
        const m = measureAt(measures, n.onset)!;
        // タイでつながる長さを含める
        let len = n.duration;
        let cur = tieNext.get(n.id);
        while (cur) {
          const e = p.events[cur];
          if (!e) break;
          len = [len[0] * e.duration[1] + e.duration[0] * len[1], len[1] * e.duration[1]] as const;
          cur = tieNext.get(cur);
        }
        const g = gcd(len[0], len[1]);
        const existing = p.lyrics.find((l) => l.noteId === n.id && l.verse === opts.verse)?.text;
        return {
          id: n.id,
          pitch: formatSpn(n.pitch),
          measure: m.number,
          offset: fmt(sub(n.onset, m.start)),
          length: fmt([len[0] / g, len[1] / g]),
          ...(existing !== undefined ? { existing } : {}),
        };
      }),
    }));
  const firstNote = lanes[0]?.notes[0]?.id ?? 'n_xxx';
  return {
    format: REQUEST_FORMAT,
    schemaVersion: EXCHANGE_VERSION,
    projectRevision: p.revision,
    language: opts.language,
    verse: opts.verse,
    sourceText: opts.sourceText,
    instructions: INSTRUCTIONS_JA,
    lanes,
    resultExample: {
      format: RESULT_FORMAT,
      schemaVersion: EXCHANGE_VERSION,
      projectRevision: p.revision,
      verse: opts.verse,
      assignments: [{ noteId: firstNote, text: 'あ', syllabic: 'single' }],
    },
  };
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

export interface LyricsImportPreview {
  readonly verse: number;
  readonly laneIds: readonly Id[];
  readonly added: number;
  readonly changed: number;
  readonly removed: number;
  readonly unchanged: number;
}

const SYLLABICS: readonly Syllabic[] = ['single', 'begin', 'middle', 'end'];

/** AI の返答から JSON を取り出す（```json ... ``` や前後の文章を許す）。 */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced ? fenced[1]! : text;
  const a = body.indexOf('{');
  const b = body.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('JSON が見つかりません');
  return JSON.parse(body.slice(a, b + 1));
}

/**
 * 結果 JSON を検査して適用する。エラーがあれば一覧を返し、曲は変えない。
 * 適用範囲：結果に含まれる音のレーンの、その番の歌詞をすべて置き換える。
 */
export function applyLyricsResult(
  p: Project,
  raw: unknown,
  opts: { force?: boolean } = {},
): CommandResult<{ preview: LyricsImportPreview }> | { ok: false; error: { code: string; message: string; needsConfirmation?: boolean }; errors: string[] } {
  const errors: string[] = [];
  const bad = (m: string) => errors.push(m);
  if (!raw || typeof raw !== 'object') return { ...fail('ai.format', '結果が JSON オブジェクトではありません'), errors: ['結果が JSON オブジェクトではありません'] };
  const r = raw as Partial<LyricsResult>;
  if (r.format !== RESULT_FORMAT) bad(`format が "${RESULT_FORMAT}" ではありません`);
  if (r.schemaVersion !== EXCHANGE_VERSION) bad(`schemaVersion が ${EXCHANGE_VERSION} ではありません`);
  if (r.projectRevision !== p.revision)
    bad(`projectRevision が古い（または違う）です：結果 ${String(r.projectRevision)}、現在 ${p.revision}。依頼後に曲を編集した場合は依頼を作り直してください`);
  const verse = r.verse;
  if (typeof verse !== 'number' || !Number.isInteger(verse) || verse < 1 || verse > 20) bad('verse が 1〜20 の整数ではありません');
  if (!Array.isArray(r.assignments)) bad('assignments が配列ではありません');
  if (errors.length > 0) return { ...fail('ai.invalid', errors[0]!), errors };

  const tieTargets = new Set(p.ties.map((t) => t.to));
  const used = new Set<Id>();
  const laneIds = new Set<Id>();
  const items: Lyric[] = [];
  r.assignments!.forEach((a, i) => {
    const at = `assignments[${i}]`;
    if (!a || typeof a !== 'object') return bad(`${at} がオブジェクトではありません`);
    const e = typeof a.noteId === 'string' ? p.events[a.noteId] : undefined;
    if (!e) return bad(`${at}：未知の noteId ${String(a.noteId)}`);
    const lane = p.lanes.find((l) => l.id === e.laneId)!;
    if (!lane.lyrics) return bad(`${at}：${lane.name} には歌詞を付けません`);
    if (e.kind !== 'note') return bad(`${at}：休符には歌詞を付けられません（${e.id}）`);
    if (tieTargets.has(e.id)) return bad(`${at}：タイの継続音には歌詞を付けられません（${e.id}）`);
    if (used.has(e.id)) return bad(`${at}：同じ音が重複しています（メリスマの継続先を含む：${e.id}）`);
    used.add(e.id);
    if (typeof a.text !== 'string' || a.text.trim() === '' || a.text.length > 40) return bad(`${at}：text が空か長すぎます`);
    if (!SYLLABICS.includes(a.syllabic as Syllabic)) return bad(`${at}：syllabic が不正です（${String(a.syllabic)}）`);
    // メリスマ：同じレーンの直後の発音から連続していること
    const ext = a.extendTo ?? [];
    if (!Array.isArray(ext)) return bad(`${at}：extendTo が配列ではありません`);
    if (ext.length > 0) {
      const notes = singableNotes(p, e.laneId);
      const k = notes.findIndex((n) => n.id === e.id);
      for (let j = 0; j < ext.length; j++) {
        const want = notes[k + 1 + j];
        if (!want || ext[j] !== want.id) return bad(`${at}：extendTo は同じ声部の直後の音から順に並べてください（${String(ext[j])}）`);
        if (used.has(want.id)) return bad(`${at}：${want.id} は別の歌詞にも使われています`);
        used.add(want.id);
      }
    }
    laneIds.add(e.laneId);
    items.push({ verse: verse!, noteId: e.id, text: a.text.trim(), syllabic: a.syllabic as Syllabic, ...(ext.length ? { extendTo: [...ext] } : {}) });
  });
  // メリスマの継続先に別の歌詞が置かれていないか（順序に依存しない再確認）
  const owners = new Set(items.map((l) => l.noteId));
  for (const l of items) for (const x of l.extendTo ?? []) if (owners.has(x)) bad(`メリスマの継続先 ${x} に別の歌詞があります`);
  if (errors.length > 0) return { ...fail('ai.invalid', `${errors.length} 件の問題があります`), errors };

  // 差分
  const before = new Map(p.lyrics.filter((l) => l.verse === verse && laneIds.has(p.events[l.noteId]?.laneId ?? '')).map((l) => [l.noteId, l]));
  let added = 0;
  let changed = 0;
  let unchanged = 0;
  for (const l of items) {
    const b = before.get(l.noteId);
    if (!b) added++;
    else if (b.text !== l.text || b.syllabic !== l.syllabic || (b.extendTo ?? []).join() !== (l.extendTo ?? []).join()) changed++;
    else unchanged++;
  }
  const removed = [...before.keys()].filter((id) => !owners.has(id)).length;
  const preview: LyricsImportPreview = { verse: verse!, laneIds: [...laneIds], added, changed, removed, unchanged };
  if ((changed > 0 || removed > 0) && !opts.force)
    return fail('ai.overwrite', `${verse}番：追加 ${added}・変更 ${changed}・削除 ${removed}（変更なし ${unchanged}）。既存の歌詞を置き換えます。よろしいですか？`, true);
  let next: Project = {
    ...p,
    lyrics: [...p.lyrics.filter((l) => !(l.verse === verse && laneIds.has(p.events[l.noteId]?.laneId ?? ''))), ...items],
  };
  for (const id of laneIds) next = { ...next, lyrics: relinkSyllabic(next, id, verse!) };
  return { ok: true, project: next, preview, notes: [`AI の歌詞を取り込みました：${verse}番 追加 ${added}・変更 ${changed}・削除 ${removed}`] };
}
