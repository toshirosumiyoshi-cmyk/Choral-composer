import { describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import {
  applyAlter,
  applyOctave,
  createSession,
  deleteSelection,
  inputPitch,
  inputPitchClass,
  inputRest,
  redo,
  setInputDuration,
  setMode,
  tapBlank,
  tapEvent,
  undo,
  type ActionResult,
  type Session,
} from '../src/editor/session';
import { createProject, laneEvents } from '../src/domain/project';
import { formatPitch, parseSpn } from '../src/domain/pitch';
import { rat } from '../src/domain/rational';
import type { NoteEvent } from '../src/domain/types';
import { validateProject } from '../src/domain/validate';
import { deserializeProject, ImportError, serializeProject } from '../src/storage/json';
import { loadCurrent, saveCurrent } from '../src/storage/autosave';

const run = (s: Session, ...fns: ((s: Session) => ActionResult)[]) => fns.reduce((acc, f) => f(acc).session, s);
const notes = (s: Session, lane: string) =>
  laneEvents(s.history.present, lane).filter((e): e is NoteEvent => e.kind === 'note');

describe('T01 旋律入力', () => {
  it('音名を連続タップすると1回ずつ配置され、設定音価だけ前進', () => {
    let s = createSession(createProject({ measures: 2 }));
    s = run(
      s,
      (x) => inputPitch(x, parseSpn('C5')),
      (x) => inputPitch(x, parseSpn('D5')),
      (x) => setInputDuration(x, { denominator: 8, dots: 0 }),
      (x) => inputPitch(x, parseSpn('E5')),
    );
    const ns = notes(s, 'S');
    expect(ns.map((n) => formatPitch(n.pitch))).toEqual(['ド5', 'レ5', 'ミ5']);
    expect(ns.map((n) => n.onset)).toEqual([
      [0, 1],
      [1, 1],
      [2, 1],
    ]);
    expect(s.editor.cursor?.time).toEqual([5, 2]);
    expect(validateProject(s.history.present)).toEqual([]);
  });
  it('臨時記号・オクターブは直前の入力音に作用し、カーソルは動かない', () => {
    let s = createSession(createProject());
    s = run(s, (x) => inputPitch(x, parseSpn('C5')), (x) => applyAlter(x, -1), (x) => applyOctave(x, -1));
    expect(formatPitch(notes(s, 'S')[0]!.pitch)).toBe('ド♭4');
    expect(s.editor.cursor?.time).toEqual([1, 1]);
  });
  it('休符入力も前進する', () => {
    let s = createSession(createProject());
    s = run(s, inputRest, (x) => inputPitch(x, parseSpn('C5')));
    expect(notes(s, 'S')[0]!.onset).toEqual([1, 1]);
  });
});

describe('T06 選択後の音名タップ', () => {
  it('音高だけ更新し、選択したまま', () => {
    let s = createSession(createProject());
    s = run(s, (x) => inputPitch(x, parseSpn('C5')), (x) => inputPitch(x, parseSpn('D5')));
    const id = notes(s, 'S')[0]!.id;
    s = run(s, (x) => tapEvent(x, id), (x) => inputPitch(x, parseSpn('G4')));
    const ns = notes(s, 'S');
    expect(ns).toHaveLength(2);
    expect(formatPitch(ns[0]!.pitch)).toBe('ソ4');
    expect(ns[0]!.onset).toEqual([0, 1]);
    expect(s.editor.selection).toEqual([id]);
  });
});

describe('T09 四声縦入力', () => {
  it('同じ時刻に S→A→T→B、最後の後に1回だけ前進', () => {
    let s = createSession(createProject());
    s = run(
      s,
      (x) => setMode(x, 'satb'),
      (x) => inputPitch(x, parseSpn('E5')),
      (x) => inputPitch(x, parseSpn('C5')),
      (x) => inputPitch(x, parseSpn('G3')),
      (x) => inputPitch(x, parseSpn('C3')),
    );
    for (const lane of ['S', 'A', 'T', 'B']) expect(notes(s, lane)[0]!.onset).toEqual([0, 1]);
    expect(s.editor.cursor).toEqual({ laneId: 'S', time: [1, 1] });
  });
});

describe('物理キーボードの最寄り音高', () => {
  it('初音は声部の基準音、以後は直前の確定音', () => {
    let s = createSession(createProject());
    s = run(s, (x) => inputPitchClass(x, 'G', 0)); // S 基準 ラ4 → ソ4
    s = run(s, (x) => inputPitchClass(x, 'C', 0)); // ソ4 から最寄り → ド5
    expect(notes(s, 'S').map((n) => formatPitch(n.pitch))).toEqual(['ソ4', 'ド5']);
  });
});

describe('空欄タップ・削除・Undo', () => {
  it('グリッド吸着と、既存音の内側をタップしたときの終端吸着', () => {
    let s = createSession(createProject());
    s = run(s, (x) => tapBlank(x, 'A', rat(7, 5)));
    expect(s.editor.cursor).toEqual({ laneId: 'A', time: [5, 4] });
  });
  it('削除後もUndoで復元、選択は存在するIDだけ', () => {
    let s = createSession(createProject());
    s = run(s, (x) => inputPitch(x, parseSpn('C5')));
    const id = notes(s, 'S')[0]!.id;
    s = run(s, (x) => tapEvent(x, id), deleteSelection);
    expect(notes(s, 'S')).toHaveLength(0);
    s = run(s, undo);
    expect(notes(s, 'S')).toHaveLength(1);
    s = run(s, redo);
    expect(notes(s, 'S')).toHaveLength(0);
    expect(s.editor.selection).toEqual([]);
  });
});

describe('T15 保存と再読込', () => {
  it('JSON 往復で同一', () => {
    let s = createSession(createProject({ piano: true }));
    s = run(s, (x) => inputPitch(x, parseSpn('C#5')), (x) => inputPitch(x, parseSpn('Db5')));
    const p = s.history.present;
    expect(deserializeProject(serializeProject(p))).toEqual(p);
  });
  it('壊れたファイル・不正データは拒否', () => {
    expect(() => deserializeProject('{')).toThrow(ImportError);
    expect(() => deserializeProject(JSON.stringify({ format: 'other' }))).toThrow(ImportError);
    const p = createProject();
    const bad = { ...p, events: { x: { id: 'x', laneId: 'ZZ', onset: [0, 1], duration: [1, 1], kind: 'rest' } } };
    expect(() => deserializeProject(serializeProject(bad as never))).toThrow(/レーン/);
  });
  it('IndexedDB 自動保存', async () => {
    const p = createProject({ title: '朝の光' });
    await saveCurrent(p);
    expect(await loadCurrent()).toEqual(p);
  });
});
