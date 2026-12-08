import { add, lt, type Rational } from './rational';
import { parseSpn } from './pitch';
import { SCHEMA_VERSION, type Id, type Lane, type MeasureDef, type MusicEvent, type Part, type Project } from './types';

let counter = 0;
/** 衝突しにくいID。crypto.randomUUID があれば使う。 */
export function newId(prefix = 'e'): Id {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return `${prefix}_${c.randomUUID().slice(0, 13)}`;
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}`;
}

export interface NewProjectOptions {
  title?: string;
  measures?: number;
  piano?: boolean;
}

/** SATB（＋任意でピアノ）の空プロジェクト。 */
export function createProject(opts: NewProjectOptions = {}): Project {
  const parts: Part[] = [
    { id: 'P_S', name: 'Soprano', kind: 'voice', staves: 1 },
    { id: 'P_A', name: 'Alto', kind: 'voice', staves: 1 },
    { id: 'P_T', name: 'Tenor', kind: 'voice', staves: 1 },
    { id: 'P_B', name: 'Bass', kind: 'voice', staves: 1 },
  ];
  const lanes: Lane[] = [
    { id: 'S', partId: 'P_S', name: 'S', staff: 1, voice: 1, clef: 'treble', referencePitch: parseSpn('A4'), lyrics: true },
    { id: 'A', partId: 'P_A', name: 'A', staff: 1, voice: 1, clef: 'treble', referencePitch: parseSpn('F4'), lyrics: true },
    { id: 'T', partId: 'P_T', name: 'T', staff: 1, voice: 1, clef: 'treble8vb', referencePitch: parseSpn('G3'), lyrics: true },
    { id: 'B', partId: 'P_B', name: 'B', staff: 1, voice: 1, clef: 'bass', referencePitch: parseSpn('C3'), lyrics: true },
  ];
  if (opts.piano) {
    parts.push({ id: 'P_PF', name: 'Piano', kind: 'piano', staves: 2 });
    lanes.push(
      { id: 'PR', partId: 'P_PF', name: '右手', staff: 1, voice: 1, clef: 'treble', referencePitch: parseSpn('C5'), lyrics: false },
      { id: 'PL', partId: 'P_PF', name: '左手', staff: 2, voice: 5, clef: 'bass', referencePitch: parseSpn('C3'), lyrics: false },
    );
  }
  const n = Math.max(1, opts.measures ?? 8);
  const measures: MeasureDef[] = [{ meter: { beats: 4, beatType: 4 }, key: { fifths: 0, mode: 'major' } }];
  for (let i = 1; i < n; i++) measures.push({});
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    metadata: { title: opts.title ?? '無題', composer: '' },
    tempo: 80,
    parts,
    lanes,
    measures,
    events: {},
    ties: [],
    slurs: [],
    lyrics: [],
    tuplets: [],
    harmonies: [],
    directions: [],
  };
}

export function eventEnd(e: MusicEvent): Rational {
  return add(e.onset, e.duration);
}

/** レーンのイベントを開始時刻順に。同時刻（重音）は ID 順。 */
export function laneEvents(project: Project, laneId: Id): MusicEvent[] {
  return Object.values(project.events)
    .filter((e) => e.laneId === laneId)
    .sort((a, b) => {
      const c = a.onset[0] * b.onset[1] - b.onset[0] * a.onset[1];
      return c !== 0 ? c : a.id < b.id ? -1 : 1;
    });
}

/** 区間 [a0,a1) と [b0,b1) が重なるか。 */
export function overlaps(a0: Rational, a1: Rational, b0: Rational, b1: Rational): boolean {
  return lt(a0, b1) && lt(b0, a1);
}

/** レーン内で [start,end) と重なるイベント。 */
export function eventsOverlapping(project: Project, laneId: Id, start: Rational, end: Rational, exclude: ReadonlySet<Id> = new Set()): MusicEvent[] {
  return laneEvents(project, laneId).filter((e) => !exclude.has(e.id) && overlaps(start, end, e.onset, eventEnd(e)));
}

/** 時刻 t 以降で最初に始まるイベントの開始（なければ undefined）。 */
export function nextOnsetAfter(project: Project, laneId: Id, t: Rational): Rational | undefined {
  const next = laneEvents(project, laneId).find((e) => !lt(e.onset, t));
  return next?.onset;
}

export function getLane(project: Project, laneId: Id): Lane {
  const l = project.lanes.find((x) => x.id === laneId);
  if (!l) throw new Error(`レーンがありません: ${laneId}`);
  return l;
}
