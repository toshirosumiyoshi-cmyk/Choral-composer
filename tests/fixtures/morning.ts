/**
 * 仕様 §11.4「朝の光」相当の検証用 fixture（連符・アクセント等はテキスト記法と同時に Phase 3 で追加）。
 * テキストパーサーがまだ無いので、コマンドで組み立てる。
 */
import { addTie, insertEvent } from '../../src/commands/edit';
import type { CommandResult } from '../../src/commands/result';
import { createProject } from '../../src/domain/project';
import { parseSpn } from '../../src/domain/pitch';
import { add, rat, type Rational } from '../../src/domain/rational';
import type { Lyric, Project } from '../../src/domain/types';

function must<T extends object>(r: CommandResult<T>) {
  if (!r.ok) throw new Error(r.error.message);
  return r;
}

/** "C5:1" のような列を順に置く（":" の後は四分音符単位の長さ、r は休符）。 */
function seq(p: Project, lane: string, start: Rational, items: string, ids?: string[]): Project {
  let t = start;
  items.split(/\s+/).forEach((tok, i) => {
    const [name, len] = tok.split(':') as [string, string];
    const d = len.includes('/') ? rat(Number(len.split('/')[0]), Number(len.split('/')[1])) : rat(Number(len));
    const id = ids?.[i];
    p = must(
      insertEvent(p, {
        laneId: lane,
        onset: t,
        duration: d,
        ...(name === 'r' ? {} : { pitch: parseSpn(name) }),
        ...(id ? { id } : {}),
      }),
    ).project;
    t = add(t, d);
  });
  return p;
}

/** 3小節：4/4 ハ長調 ×2、3/4 ト長調 ×1。 */
export function morningFixture(): Project {
  let p = createProject({ title: '朝の光', measures: 3, piano: true });
  p = {
    ...p,
    metadata: { title: '朝の光', composer: 'Test fixture' },
    measures: [
      p.measures[0]!,
      {},
      { meter: { beats: 3, beatType: 4 }, key: { fifths: 1, mode: 'major' }, rehearsal: 'A', tempo: 72 },
    ],
  };
  // M1
  p = seq(p, 'S', rat(0), 'C5:1 D5:1/2 E5:1/2 F5:1 F5:1', ['s1', 's2', 's3', 's4', 's5']);
  p = seq(p, 'A', rat(0), 'E4:2 D4:2', ['a1', 'a2']);
  p = seq(p, 'T', rat(0), 'G3:2 A3:2');
  p = seq(p, 'B', rat(0), 'C3:2 F3:2');
  // ピアノ重音：同じ chordGroupId（重音入力 UI は Phase 4）
  for (const [i, n] of ['C4', 'E4', 'G4'].entries())
    p = must(insertEvent(p, { laneId: 'PR', onset: rat(0), duration: rat(2), pitch: parseSpn(n), id: `pr1_${i}`, chordGroupId: 'ch1' })).project;
  for (const [i, n] of ['F4', 'A4', 'C5'].entries())
    p = must(insertEvent(p, { laneId: 'PR', onset: rat(2), duration: rat(2), pitch: parseSpn(n), id: `pr2_${i}`, chordGroupId: 'ch2' })).project;
  p = seq(p, 'PL', rat(0), 'C2:2 F2:2');
  p = must(addTie(p, 's4', 's5')).project;
  p = { ...p, slurs: [{ id: 'sl1', start: 's1', end: 's3' }] };
  // M2：小節線をまたぐ音（B の付点全音符相当 = 4拍＋次小節1拍 → 自動タイ）
  p = seq(p, 'S', rat(4), 'G4:1 A4:1 B4:1 C5:1', ['s6', 's7', 's8', 's9']);
  p = seq(p, 'A', rat(4), 'E4:2 F4:2');
  p = seq(p, 'T', rat(4), 'G3:2 r:1 A3:1');
  p = seq(p, 'B', rat(4), 'C3:5', ['b_long']);
  p = seq(p, 'PR', rat(4), 'C4:1/2 E4:1/2 G4:1/2 E4:1/2 C4:1/2 E4:1/2 G4:1/2 E4:1/2');
  p = seq(p, 'PL', rat(4), 'C2:4');
  // M3（ト長調 3/4）
  p = seq(p, 'S', rat(8), 'F#5:1 E5:1 D5:1');
  p = seq(p, 'A', rat(8), 'D4:2 G4:1');
  p = seq(p, 'T', rat(8), 'B3:3');
  p = seq(p, 'B', rat(9), 'G2:2');
  p = seq(p, 'PR', rat(8), 'G4:3');
  p = seq(p, 'PL', rat(8), 'r:3');

  const lyrics: Lyric[] = [
    { verse: 1, noteId: 's1', text: 'あ', syllabic: 'single' },
    { verse: 1, noteId: 's2', text: 'さ', syllabic: 'single' },
    { verse: 1, noteId: 's3', text: 'の', syllabic: 'single' },
    { verse: 1, noteId: 's4', text: 'ひ', syllabic: 'single' },
    { verse: 1, noteId: 's6', text: 'か', syllabic: 'single', extendTo: ['s7', 's8'] },
    { verse: 1, noteId: 's9', text: 'り', syllabic: 'single' },
    { verse: 2, noteId: 's6', text: 'Glo', syllabic: 'begin' },
    { verse: 2, noteId: 's7', text: 'ry', syllabic: 'end' },
    { verse: 2, noteId: 's8', text: 'to', syllabic: 'single' },
    { verse: 2, noteId: 's9', text: 'light & "sun"', syllabic: 'single' },
    { verse: 1, noteId: 'a1', text: 'あ', syllabic: 'single' },
    { verse: 1, noteId: 'a2', text: 'さ', syllabic: 'single' },
  ];
  return { ...p, lyrics };
}
