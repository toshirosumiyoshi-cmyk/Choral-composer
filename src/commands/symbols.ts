/**
 * 演奏記号・曲構造（仕様 §7）。記号は音符の長さを変えない。
 * - 音符の記号（アクセント等）：選択した音に付け外し
 * - 指示（強弱・松葉・文字・ペダル・セーニョ・コーダ）：時点／範囲に置く
 * - 小節の構造（反復・番括弧・練習番号・テンポ）
 */
import { totalLength, computeMeasures } from '../domain/measures';
import { newId } from '../domain/project';
import { eq, gt, lt, type Rational } from '../domain/rational';
import { DYNAMICS } from '../domain/validate';
import type { Direction, DirectionKind, Id, Mark, MeasureDef, NoteEvent, Project } from '../domain/types';
import { fail, type CommandResult } from './result';

export const MARK_LABELS: Record<Mark, string> = {
  accent: 'アクセント',
  staccato: 'スタッカート',
  tenuto: 'テヌート',
  marcato: 'マルカート',
  fermata: 'フェルマータ',
  breath: 'ブレス',
  caesura: '休止（//）',
  trill: 'トリル',
  arpeggio: 'アルペジオ',
};
export const MARK_GLYPHS: Record<Mark, string> = {
  accent: '>',
  staccato: '・',
  tenuto: '－',
  marcato: '^',
  fermata: '𝄐',
  breath: '’',
  caesura: '//',
  trill: 'tr',
  arpeggio: '⌇',
};

/** 選択した音符に記号を付ける（全部に付いていれば外す）。 */
export function toggleMark(p: Project, ids: readonly Id[], mark: Mark): CommandResult {
  const notes = ids.map((id) => p.events[id]).filter((e): e is NoteEvent => e?.kind === 'note');
  if (notes.length === 0) return fail('mark.none', '記号を付ける音を選んでください');
  // 重音は同じグループの音すべてに
  const groups = new Set(notes.map((n) => n.chordGroupId).filter(Boolean));
  const targets = Object.values(p.events).filter(
    (e): e is NoteEvent => e.kind === 'note' && (notes.some((n) => n.id === e.id) || (!!e.chordGroupId && groups.has(e.chordGroupId))),
  );
  const all = targets.every((n) => n.marks?.includes(mark));
  const events = { ...p.events };
  for (const n of targets) {
    const marks = all ? (n.marks ?? []).filter((m) => m !== mark) : [...new Set([...(n.marks ?? []), mark])];
    const { marks: _m, ...rest } = n;
    void _m;
    events[n.id] = marks.length > 0 ? { ...rest, marks } : rest;
  }
  return { ok: true, project: { ...p, events }, notes: [`${MARK_LABELS[mark]}を${all ? '外しました' : '付けました'}`] };
}

export interface DirectionSpec {
  readonly time: Rational;
  readonly end?: Rational;
  readonly target: 'all' | Id;
  readonly kind: DirectionKind;
  readonly value: string;
}

/** 指示を置く。同じ時刻・対象・種類の強弱は置き換える。 */
export function addDirection(p: Project, d: DirectionSpec): CommandResult<{ id: Id }> {
  const end = totalLength(computeMeasures(p));
  if (lt(d.time, [0, 1]) || !lt(d.time, end)) return fail('direction.time', '位置が曲の外です');
  if (d.target !== 'all' && !p.lanes.some((l) => l.id === d.target)) return fail('direction.target', '対象の声部がありません');
  if (d.kind === 'dynamic' && !DYNAMICS.includes(d.value)) return fail('direction.value', `未対応の強弱です: ${d.value}`);
  if (d.kind === 'words' && (d.value.trim() === '' || d.value.length > 60)) return fail('direction.value', '文字を入れてください（60文字まで）');
  if (d.kind === 'wedge' || d.kind === 'pedal') {
    if (!d.end || !gt(d.end, d.time)) return fail('direction.end', '範囲を選んでください（終わりが始まりより後）');
    if (gt(d.end, end)) return fail('direction.end', '範囲が曲の外です');
  }
  const replaced = p.directions.filter((x) => !(x.kind === d.kind && d.kind === 'dynamic' && eq(x.time, d.time) && x.target === d.target));
  const id = newId('d');
  const dir: Direction = {
    id,
    time: d.time,
    target: d.target,
    kind: d.kind,
    value: d.kind === 'words' ? d.value.trim() : d.value,
    ...((d.kind === 'wedge' || d.kind === 'pedal') && d.end ? { end: d.end } : {}),
  };
  const directions = [...replaced, dir].sort((a, b) => (lt(a.time, b.time) ? -1 : gt(a.time, b.time) ? 1 : 0));
  return { ok: true, project: { ...p, directions }, id };
}

/** [start, end) に始まる指示を外す（target を指定するとその対象のみ）。 */
export function removeDirectionsIn(p: Project, start: Rational, end: Rational, target?: 'all' | Id): CommandResult {
  const hit = p.directions.filter((d) => !lt(d.time, start) && lt(d.time, end) && (target === undefined || d.target === target));
  if (hit.length === 0) return fail('direction.none', 'この範囲に記号（強弱・松葉・文字など）はありません');
  const drop = new Set(hit);
  return { ok: true, project: { ...p, directions: p.directions.filter((d) => !drop.has(d)) }, notes: [`記号を${hit.length}個外しました`] };
}

export type MeasurePatch = {
  readonly [K in 'repeatStart' | 'repeatEnd' | 'ending' | 'rehearsal' | 'tempo']?: MeasureDef[K] | null;
};

/** 小節の構造を変える（null で外す）。 */
export function setMeasureFlags(p: Project, measureNumber: number, patch: MeasurePatch): CommandResult {
  const i = measureNumber - 1;
  const def = p.measures[i];
  if (!def) return fail('measure', '小節がありません');
  if (patch.repeatEnd != null && (!Number.isInteger(patch.repeatEnd) || patch.repeatEnd < 2 || patch.repeatEnd > 10))
    return fail('measure.repeat', '反復回数は 2〜10 です');
  if (patch.ending != null && !/^[1-9](,[1-9])*$/.test(patch.ending)) return fail('measure.ending', '番括弧は 1、2、1,2 の形で入れてください');
  if (patch.tempo != null && (!Number.isInteger(patch.tempo) || patch.tempo < 20 || patch.tempo > 400)) return fail('measure.tempo', 'テンポは 20〜400 です');
  if (patch.rehearsal != null && (patch.rehearsal.trim() === '' || patch.rehearsal.length > 8)) return fail('measure.rehearsal', '練習番号は 1〜8 文字です');
  const next: Record<string, unknown> = { ...def };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === false) delete next[k];
    else if (v !== undefined) next[k] = typeof v === 'string' ? v.trim() : v;
  }
  const measures = [...p.measures];
  measures[i] = next as MeasureDef;
  return { ok: true, project: { ...p, measures } };
}
