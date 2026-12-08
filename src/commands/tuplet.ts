/**
 * 連符コマンド。
 * - 空欄に連符の枠を作る → 以後その枠の中の入力は「1つ分」ずつ前進する。
 * - 既存の1音（または重音）を連符に分ける → 同じ音高の a 個の音（歌詞・入りのタイ/スラーは最初の音に残す）。
 * - 解除 → 区間全体を最初の音1つにまとめる（他の音は削除）。
 * v1：入れ子なし、1小節内、1つ分の記譜音価が単一音符で書けること（例：1拍の 3:2 → 8分）。
 */
import { computeMeasures, measureAt } from '../domain/measures';
import { eventEnd, eventsOverlapping, newId } from '../domain/project';
import { add, eq, gt, isPositive, lt, mul, rat, type Rational } from '../domain/rational';
import { MAX_TUPLET, tupletEnd, tupletMembers, tupletProblems, tupletUnit, tupletUnitWritten, tupletsOverlapping } from '../domain/tuplets';
import type { Id, MusicEvent, NoteEvent, Project, TupletGroup } from '../domain/types';
import { fail, type CommandResult } from './result';

export interface TupletSpec {
  laneId: Id;
  onset: Rational;
  /** 区間の実時間長。 */
  duration: Rational;
  actual: number;
  normal: number;
}

/** 連符 a 個を b 個分の時間に入れるときの、一般的な b（3→2, 5→4, 6→4, 7→4, 2→3, 4→3）。 */
export function defaultNormal(actual: number, compound = false): number {
  if (compound) return actual === 2 ? 3 : actual === 4 ? 3 : actual === 3 ? 2 : 2 ** Math.floor(Math.log2(actual));
  if (actual === 2) return 3;
  return 2 ** Math.floor(Math.log2(actual));
}

function checkSpec(p: Project, s: TupletSpec): CommandResult | null {
  if (!p.lanes.some((l) => l.id === s.laneId)) return fail('lane', 'レーンがありません');
  if (!Number.isInteger(s.actual) || !Number.isInteger(s.normal) || s.actual < 2 || s.normal < 1 || s.actual > MAX_TUPLET || s.normal > MAX_TUPLET)
    return fail('tuplet.ratio', `連符の比率は 2〜${MAX_TUPLET} の整数で指定してください`);
  if (s.actual === s.normal) return fail('tuplet.ratio', '連符の数と基準の数が同じです');
  if (!isPositive(s.duration)) return fail('tuplet.duration', '連符の長さが0です');
  const ms = computeMeasures(p);
  const m = measureAt(ms, s.onset);
  if (!m || gt(add(s.onset, s.duration), add(m.start, m.length))) return fail('tuplet.barline', '連符は1小節の中に収めてください');
  if (!tupletUnitWritten(s)) return fail('tuplet.unit', 'この長さと比率では連符の1つ分を音符で書けません');
  if (tupletsOverlapping(p, s.laneId, s.onset, add(s.onset, s.duration)).length > 0)
    return fail('tuplet.nested', '連符の中に連符は作れません（入れ子は未対応）');
  return null;
}

function finish(p: Project, extra: { tupletId: Id; ids: Id[] }): CommandResult<{ tupletId: Id; ids: Id[] }> {
  const probs = tupletProblems(p);
  if (probs.length > 0) return fail(probs[0]!.code, probs[0]!.message);
  return { ok: true, project: p, ...extra };
}

/**
 * 連符を作る。区間が空欄なら枠だけ、区間ちょうどの1音（または重音）なら a 個に分ける。
 * それ以外の重なりは拒否（無断で既存音を変えない）。
 */
export function makeTuplet(p: Project, s: TupletSpec): CommandResult<{ tupletId: Id; ids: Id[] }> {
  const bad = checkSpec(p, s);
  if (bad) return bad as CommandResult<never>;
  const end = add(s.onset, s.duration);
  const hits = eventsOverlapping(p, s.laneId, s.onset, end);
  const group: TupletGroup = { id: newId('tp'), laneId: s.laneId, onset: s.onset, duration: s.duration, actual: s.actual, normal: s.normal };
  if (hits.length === 0) return finish({ ...p, tuplets: [...p.tuplets, group] }, { tupletId: group.id, ids: [] });

  const head = hits[0]!;
  const sameSpan = hits.every((h) => eq(h.onset, s.onset) && eq(h.duration, s.duration));
  const chordOk =
    hits.length === 1 ||
    (head.kind === 'note' && head.chordGroupId !== undefined && hits.every((h) => h.kind === 'note' && h.chordGroupId === head.chordGroupId));
  if (!sameSpan || !chordOk) return fail('tuplet.occupied', '連符にできるのは、空欄か、区間ちょうどの1つの音（重音）です');

  const unit = tupletUnit(group);
  const events: Record<Id, MusicEvent> = { ...p.events };
  const ids: Id[] = [];
  let ties = p.ties;
  let slurs = p.slurs;
  const groupIds: Id[] = []; // 各位置の重音グループ
  for (let i = 0; i < s.actual; i++) groupIds.push(i === 0 && head.kind === 'note' && head.chordGroupId ? head.chordGroupId : newId('ch'));
  for (const h of hits) {
    const { written: _w, ...base } = h;
    void _w;
    let lastId = h.id;
    for (let i = 0; i < s.actual; i++) {
      const id = i === 0 ? h.id : newId(h.kind === 'note' ? 'n' : 'r');
      const onset = add(s.onset, mul(unit, rat(i)));
      const ev = { ...base, id, onset, duration: unit, tupletIds: [group.id] } as MusicEvent;
      if (ev.kind === 'note' && hits.length > 1) (ev as { chordGroupId?: Id }).chordGroupId = groupIds[i];
      if (ev.kind === 'note' && i > 0 && (ev as NoteEvent).marks) {
        const { marks: _m, ...rest } = ev as NoteEvent;
        void _m;
        events[id] = rest;
      } else events[id] = ev;
      ids.push(id);
      lastId = id;
    }
    // 外へ出ていくタイ・スラーの終端は最後の音へ
    ties = ties.map((t) => (t.from === h.id ? { ...t, from: lastId } : t));
    slurs = slurs.map((x) => (x.end === h.id && x.start !== h.id ? { ...x, end: lastId } : x));
  }
  return finish({ ...p, events, ties, slurs, tuplets: [...p.tuplets, group] }, { tupletId: group.id, ids });
}

/** 連符を解除：区間全体を最初の音（重音）1つにまとめる。空の枠は削除するだけ。 */
export function removeTuplet(p: Project, tupletId: Id): CommandResult<{ tupletId: Id; ids: Id[] }> {
  const t = p.tuplets.find((x) => x.id === tupletId);
  if (!t) return fail('missing', '連符がありません');
  const members = tupletMembers(p, t);
  const tuplets = p.tuplets.filter((x) => x.id !== tupletId);
  if (members.length === 0) return { ok: true, project: { ...p, tuplets }, tupletId, ids: [] };
  const first = members[0]!;
  const firstGroup = members.filter((e) => eq(e.onset, first.onset));
  const keep = new Set(firstGroup.map((e) => e.id));
  const drop = new Set(members.filter((e) => !keep.has(e.id)).map((e) => e.id));
  const events: Record<Id, MusicEvent> = {};
  for (const [k, e] of Object.entries(p.events)) {
    if (drop.has(k)) continue;
    if (keep.has(k)) {
      const { tupletIds: _t, written: _w, ...rest } = e;
      void _t;
      void _w;
      events[k] = { ...rest, onset: t.onset, duration: t.duration } as MusicEvent;
    } else events[k] = e;
  }
  const last = members[members.length - 1]!;
  const lastOut = p.ties.filter((x) => x.from === last.id);
  const ties = [
    ...p.ties.filter((x) => !drop.has(x.from) && !drop.has(x.to) && !keep.has(x.from)),
    // 最後の音から外へのタイは、最初の音が同音なら引き継ぐ
    ...lastOut
      .filter(() => firstGroup.length === 1 && first.kind === 'note' && last.kind === 'note' && JSON.stringify(first.pitch) === JSON.stringify(last.pitch))
      .map((x) => ({ ...x, from: first.id })),
  ].filter((x) => events[x.from] && events[x.to] && eq(eventEnd(events[x.from]!), events[x.to]!.onset));
  const slurs = p.slurs
    .map((x) => (drop.has(x.end) ? { ...x, end: first.id } : x))
    .filter((x) => !drop.has(x.start) && x.start !== x.end && events[x.start] && events[x.end]);
  const lyrics = p.lyrics
    .filter((l) => !drop.has(l.noteId))
    .map((l) => (l.extendTo?.some((x) => drop.has(x)) ? { ...l, extendTo: l.extendTo.filter((x) => !drop.has(x)) } : l));
  const next = { ...p, events, ties, slurs, lyrics, tuplets };
  const probs = tupletProblems(next);
  if (probs.length > 0) return fail(probs[0]!.code, probs[0]!.message);
  return { ok: true, project: next, tupletId, ids: [...keep], ...(drop.size > 0 ? { notes: [`連符を解除し、${drop.size}個の音をまとめました`] } : {}) };
}

/** 連符の中で、時刻 t から入れる長さ（1つ分。区間末で切る）。 */
export function tupletInputDuration(t: TupletGroup, at: Rational): Rational {
  const unit = tupletUnit(t);
  const left = add(tupletEnd(t), mul(at, rat(-1)));
  return lt(left, unit) ? left : unit;
}
