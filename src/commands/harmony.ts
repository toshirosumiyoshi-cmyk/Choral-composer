/**
 * 和音入力（四声へ一括配置）と和声ラベル。
 * ラベルを付けても既存音は変えない。配置は1トランザクション。
 */
import { eventsOverlapping, newId } from '../domain/project';
import { add, eq, isPositive, type Rational } from '../domain/rational';
import type { Pitch } from '../domain/pitch';
import { tupletsOverlapping } from '../domain/tuplets';
import type { ChordSpec, HarmonyEvent, Id, MusicEvent, Project } from '../domain/types';
import { ensureLength } from './edit';
import { fail, type CommandResult } from './result';

export interface ChordPlacement {
  time: Rational;
  duration: Rational;
  /** S, A, T, B のレーン ID。 */
  laneIds: readonly Id[];
  /** レーンごとの音（null は休符）。 */
  pitches: readonly (Pitch | null)[];
  label?: { text: string; chord?: ChordSpec };
}

export interface ChordPlaceOptions {
  /** 既存の音を消して置き換える。 */
  replace?: boolean;
}

export function placeChord(p: Project, c: ChordPlacement, opts: ChordPlaceOptions = {}): CommandResult<{ ids: Id[] }> {
  if (!isPositive(c.duration)) return fail('duration', '長さが0です');
  if (c.laneIds.length !== c.pitches.length) return fail('chord.lanes', '声部と音の数が一致しません');
  const end = add(c.time, c.duration);
  for (const l of c.laneIds) {
    if (!p.lanes.some((x) => x.id === l)) return fail('lane', `レーンがありません: ${l}`);
    if (tupletsOverlapping(p, l, c.time, end).length > 0) return fail('chord.tuplet', '連符の区間には和音を配置できません');
  }
  const hits = c.laneIds.flatMap((l) => eventsOverlapping(p, l, c.time, end));
  if (hits.length > 0 && !opts.replace) return fail('collision', `配置先に既存の音が${hits.length}個あります。置き換えますか？`, true);
  const drop = new Set(hits.map((e) => e.id));
  const events: Record<Id, MusicEvent> = {};
  for (const [k, e] of Object.entries(p.events)) if (!drop.has(k)) events[k] = e;
  const ids: Id[] = [];
  c.laneIds.forEach((laneId, i) => {
    const pitch = c.pitches[i] ?? null;
    const id = newId(pitch ? 'n' : 'r');
    events[id] = pitch
      ? { id, laneId, onset: c.time, duration: c.duration, kind: 'note', pitch }
      : { id, laneId, onset: c.time, duration: c.duration, kind: 'rest' };
    ids.push(id);
  });
  let proj: Project = {
    ...p,
    events,
    ties: p.ties.filter((t) => !drop.has(t.from) && !drop.has(t.to)),
    slurs: p.slurs.filter((s) => !drop.has(s.start) && !drop.has(s.end)),
    lyrics: p.lyrics
      .filter((l) => !drop.has(l.noteId))
      .map((l) => (l.extendTo?.some((x) => drop.has(x)) ? { ...l, extendTo: l.extendTo.filter((x) => !drop.has(x)) } : l)),
  };
  proj = ensureLength(proj, end);
  if (c.label) proj = setHarmonyLabelRaw(proj, c.time, c.label.text, c.label.chord);
  return { ok: true, project: proj, ids, ...(hits.length > 0 ? { notes: [`${hits.length}個の音を置き換えました`] } : {}) };
}

function setHarmonyLabelRaw(p: Project, time: Rational, text: string, chord?: ChordSpec): Project {
  const others = p.harmonies.filter((h) => !eq(h.time, time));
  const h: HarmonyEvent = { id: newId('h'), time, label: text, ...(chord ? { chord } : {}) };
  return { ...p, harmonies: [...others, h].sort((a, b) => a.time[0] * b.time[1] - b.time[0] * a.time[1]) };
}

/** 和声ラベルを付ける（同じ時刻のラベルは置き換え）。空文字なら外す。 */
export function setHarmonyLabel(p: Project, time: Rational, text: string, chord?: ChordSpec): CommandResult {
  const trimmed = text.trim();
  if (trimmed === '') {
    const left = p.harmonies.filter((h) => !eq(h.time, time));
    if (left.length === p.harmonies.length) return fail('harmony.missing', 'この位置に和声ラベルはありません');
    return { ok: true, project: { ...p, harmonies: left } };
  }
  if (trimmed.length > 40) return fail('harmony.long', 'ラベルが長すぎます（40文字まで）');
  return { ok: true, project: setHarmonyLabelRaw(p, time, trimmed, chord) };
}
