/**
 * 歌詞コマンド（純粋）。歌詞は音符IDに付く独立レイヤーで、音高・音価は変えない。
 * - 割当は「開始音から発音する音（タイの継続音を除く）へ順に」。後続の割当は詰めない。
 * - 既存の歌詞（同じ番）を上書きする場合は確認を求める。
 * - 音節区分（single/begin/middle/end）は前後のハイフンから毎回付け直す。
 */
import { hyphenAfter, singableNotes, type LyricUnit } from '../domain/lyrics';
import { lt } from '../domain/rational';
import type { Id, Lyric, Project, Syllabic } from '../domain/types';
import { fail, type CommandResult } from './result';

export interface LyricPlan {
  /** 割り当てる音と単位（先頭から順）。 */
  readonly placed: readonly { readonly noteId: Id; readonly unit: LyricUnit }[];
  /** 音が足りず割り当てられない単位の数。 */
  readonly leftover: number;
  /** 上書きされる既存の歌詞（同じ番）の数。 */
  readonly overwrite: number;
  /** 開始音から曲末までの発音数。 */
  readonly available: number;
  /** 割当の次の発音（個別入力で次に進む先）。 */
  readonly nextNoteId: Id | null;
}

export interface LyricTarget {
  readonly laneId: Id;
  readonly verse: number;
  readonly startNoteId: Id;
}

function checkTarget(p: Project, t: LyricTarget): string | null {
  const lane = p.lanes.find((l) => l.id === t.laneId);
  if (!lane) return 'レーンがありません';
  if (!lane.lyrics) return `${lane.name} には歌詞を付けません`;
  if (!Number.isInteger(t.verse) || t.verse < 1 || t.verse > 20) return '番号は 1〜20 で指定してください';
  const e = p.events[t.startNoteId];
  if (!e || e.laneId !== t.laneId) return '歌詞を付ける音を選んでください';
  if (e.kind !== 'note') return '休符には歌詞を付けられません';
  if (p.ties.some((x) => x.to === e.id)) return 'タイの継続音には歌詞を付けられません（タイの最初の音に付けます）';
  return null;
}

/** 割当の見通し（適用前のプレビュー）。 */
export function planLyrics(p: Project, t: LyricTarget, units: readonly LyricUnit[]): LyricPlan | string {
  const bad = checkTarget(p, t);
  if (bad) return bad;
  const notes = singableNotes(p, t.laneId);
  const idx = notes.findIndex((n) => n.id === t.startNoteId);
  if (idx < 0) return '和音の2音目以降には歌詞を付けられません';
  const consumed = notes.slice(idx, idx + units.length);
  const ids = new Set(consumed.map((n) => n.id));
  let overwrite = 0;
  for (const l of p.lyrics) {
    if (l.verse !== t.verse) continue;
    if (ids.has(l.noteId)) overwrite++;
    overwrite += (l.extendTo ?? []).filter((x) => ids.has(x)).length;
  }
  return {
    placed: consumed.map((n, i) => ({ noteId: n.id, unit: units[i]! })),
    leftover: Math.max(0, units.length - consumed.length),
    overwrite,
    available: notes.length - idx,
    nextNoteId: notes[idx + consumed.length]?.id ?? null,
  };
}

export interface LyricApplyOptions {
  /** 既存の歌詞の上書きを確認済み。 */
  readonly force?: boolean;
}

/** 開始音から順に歌詞を流し込む（1単位 = 1発音）。 */
export function applyLyrics(
  p: Project,
  t: LyricTarget,
  units: readonly LyricUnit[],
  opts: LyricApplyOptions = {},
): CommandResult<{ plan: LyricPlan }> {
  if (units.length === 0) return fail('lyric.empty', '歌詞が空です');
  const plan = planLyrics(p, t, units);
  if (typeof plan === 'string') return fail('lyric.target', plan);
  if (plan.placed.length === 0) return fail('lyric.none', '割り当てられる音がありません');
  if (plan.overwrite > 0 && !opts.force)
    return fail('lyric.overwrite', `${t.verse}番の既存の歌詞 ${plan.overwrite} 個を上書きします。よろしいですか？`, true);

  const consumed = new Set(plan.placed.map((x) => x.noteId));
  const notes = singableNotes(p, t.laneId);
  const idx = notes.findIndex((n) => n.id === t.startNoteId);
  // 対象の音の既存歌詞（同じ番）を外し、メリスマは対象の手前で切る
  const list: Lyric[] = [];
  for (const l of p.lyrics) {
    if (l.verse === t.verse && consumed.has(l.noteId)) continue;
    if (l.verse === t.verse && l.extendTo?.some((x) => consumed.has(x))) {
      const cut = l.extendTo.findIndex((x) => consumed.has(x));
      const rest = l.extendTo.slice(0, cut);
      const { extendTo: _e, ...base } = l;
      void _e;
      list.push(rest.length > 0 ? { ...base, extendTo: rest } : base);
    } else list.push(l);
  }
  // 先頭が _ のときに延ばす直前の音節
  let current: number | null = null;
  const prevNote = notes[idx - 1];
  if (prevNote) {
    const k = list.findIndex(
      (l) => l.verse === t.verse && (l.noteId === prevNote.id || l.extendTo?.[l.extendTo.length - 1] === prevNote.id),
    );
    if (k >= 0) current = k;
  }
  const notesOut: string[] = [];
  for (const { noteId, unit } of plan.placed) {
    if (unit.kind === 'syl') {
      list.push({ verse: t.verse, noteId, text: unit.text, syllabic: unit.hyphen ? 'begin' : 'single' });
      current = list.length - 1;
    } else if (unit.kind === 'melisma') {
      if (current === null) {
        notesOut.push('延ばす音節がない「_」は歌詞なしとして扱いました');
        continue;
      }
      const owner = list[current]!;
      list[current] = { ...owner, extendTo: [...(owner.extendTo ?? []), noteId] };
    } else current = null;
  }
  if (plan.leftover > 0) notesOut.push(`音が足りず ${plan.leftover} 個の音節は入りませんでした`);
  const project = { ...p, lyrics: relinkSyllabic({ ...p, lyrics: list }, t.laneId, t.verse) };
  return { ok: true, project, plan, ...(notesOut.length ? { notes: notesOut } : {}) };
}

/** 指定した音の歌詞（その番）を外す。メリスマの途中なら延長もそこで切る。 */
export function removeLyrics(p: Project, noteIds: readonly Id[], verse: number): CommandResult {
  const ids = new Set(noteIds);
  let changed = 0;
  const lanes = new Set<Id>();
  const list: Lyric[] = [];
  for (const l of p.lyrics) {
    if (l.verse !== verse) {
      list.push(l);
      continue;
    }
    const lane = p.events[l.noteId]?.laneId;
    if (ids.has(l.noteId)) {
      changed++;
      if (lane) lanes.add(lane);
      continue;
    }
    const cut = l.extendTo?.findIndex((x) => ids.has(x)) ?? -1;
    if (cut >= 0) {
      changed++;
      if (lane) lanes.add(lane);
      const rest = l.extendTo!.slice(0, cut);
      const { extendTo: _e, ...base } = l;
      void _e;
      list.push(rest.length > 0 ? { ...base, extendTo: rest } : base);
    } else list.push(l);
  }
  if (changed === 0) return fail('lyric.missing', `${verse}番の歌詞はありません`);
  let proj: Project = { ...p, lyrics: list };
  for (const lane of lanes) proj = { ...proj, lyrics: relinkSyllabic(proj, lane, verse) };
  return { ok: true, project: proj, notes: [`歌詞を${changed}か所外しました`] };
}

/** レーン・番ごとに、前後のハイフンから音節区分を付け直す。 */
export function relinkSyllabic(p: Project, laneId: Id, verse: number): Lyric[] {
  const mine = p.lyrics
    .map((l, i) => ({ l, i, e: p.events[l.noteId] }))
    .filter((x) => x.l.verse === verse && x.e?.laneId === laneId)
    .sort((a, b) => (lt(a.e!.onset, b.e!.onset) ? -1 : lt(b.e!.onset, a.e!.onset) ? 1 : 0));
  const out = [...p.lyrics];
  let before = false;
  for (const { l, i } of mine) {
    const after = hyphenAfter(l);
    const syllabic: Syllabic = before ? (after ? 'middle' : 'end') : after ? 'begin' : 'single';
    if (syllabic !== l.syllabic) out[i] = { ...l, syllabic };
    before = after;
  }
  return out;
}
