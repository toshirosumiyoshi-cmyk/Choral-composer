import { describe, expect, it } from 'vitest';
import { addTie, insertEvent, replacePitch } from '../src/commands/edit';
import { applyLyrics, planLyrics, removeLyrics } from '../src/commands/lyrics';
import { moveEvents } from '../src/commands/range';
import type { CommandResult } from '../src/commands/result';
import { lyricCells, singableNotes, splitLyrics } from '../src/domain/lyrics';
import { createProject, laneEvents } from '../src/domain/project';
import { parseSpn } from '../src/domain/pitch';
import { rat } from '../src/domain/rational';
import type { Project } from '../src/domain/types';
import { assertValid } from '../src/domain/validate';
import * as S from '../src/editor/session';
import { exportMusicXml } from '../src/musicxml/export';
import { parseNotation, serializeNotation } from '../src/notation/text';

function must<T extends object>(r: CommandResult<T>) {
  if (!r.ok) throw new Error(r.error.message);
  assertValid(r.project);
  return r;
}

/** S に四分音符を n 個（C5 から順に）。 */
function melody(n: number, extra: (p: Project) => Project = (p) => p): Project {
  let p = createProject();
  const spn = ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'G5', 'F5'];
  for (let i = 0; i < n; i++) p = must(insertEvent(p, { laneId: 'S', onset: rat(i), duration: rat(1), pitch: parseSpn(spn[i % spn.length]!) })).project;
  return extra(p);
}
const ids = (p: Project) => laneEvents(p, 'S').map((e) => e.id);
const texts = (p: Project, verse = 1) => {
  const cells = lyricCells(p, verse);
  return ids(p).map((id) => {
    const c = cells.get(id);
    return c ? (c.extend ? '_' : c.text + (c.hyphen ? '-' : '')) : '·';
  });
};

describe('歌詞の分割', () => {
  it('日本語は1文字1音、拗音はまとまる、句読点は捨てる', () => {
    expect(splitLyrics('はるの　ひかり、きゃっ').map((u) => (u.kind === 'syl' ? u.text : u.kind))).toEqual([
      'は', 'る', 'の', 'ひ', 'か', 'り', 'きゃ', 'っ',
    ]);
  });
  it('_ はメリスマ、* は歌詞なし、Glo- ry はハイフン、引用符は分割しない', () => {
    const u = splitLyrics('Glo- ry _ * "かっ" to');
    expect(u).toEqual([
      { kind: 'syl', text: 'Glo', hyphen: true },
      { kind: 'syl', text: 'ry', hyphen: false },
      { kind: 'melisma' },
      { kind: 'skip' },
      { kind: 'syl', text: 'かっ', hyphen: false },
      { kind: 'syl', text: 'to', hyphen: false },
    ]);
  });
  it('日本語に続けた _ もメリスマになる', () => {
    expect(splitLyrics('あ_い').map((u) => u.kind)).toEqual(['syl', 'melisma', 'syl']);
  });
  it('閉じない引用符はエラー', () => {
    expect(() => splitLyrics('"あ')).toThrow('引用符');
  });
});

describe('歌詞の割当（T12）', () => {
  it('選んだ音から順に割り当て、次の発音を返す', () => {
    const p = melody(4);
    const r = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[1]! }, splitLyrics('はる')));
    expect(texts(r.project)).toEqual(['·', 'は', 'る', '·']);
    expect(r.plan.nextNoteId).toBe(ids(p)[3]);
  });

  it('休符とタイの継続音には割り当てない', () => {
    let p = melody(2);
    p = must(insertEvent(p, { laneId: 'S', onset: rat(2), duration: rat(1) })).project; // 休符
    p = must(insertEvent(p, { laneId: 'S', onset: rat(3), duration: rat(1), pitch: parseSpn('E5') })).project;
    p = must(insertEvent(p, { laneId: 'S', onset: rat(4), duration: rat(1), pitch: parseSpn('E5') })).project;
    const [a, , , d, e] = ids(p);
    p = must(addTie(p, d!, e!)).project;
    expect(singableNotes(p, 'S').map((n) => n.id)).toEqual([a, ids(p)[1], d]);
    const r = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: a! }, splitLyrics('あ い う え')));
    expect(r.plan.placed.length).toBe(3);
    expect(r.plan.leftover).toBe(1);
    expect(r.notes?.join()).toContain('1 個の音節は入りませんでした');
  });

  it('タイの継続音・休符を開始音にすると拒否', () => {
    let p = melody(2);
    p = must(replacePitch(p, ids(p)[1]!, parseSpn('C5'))).project;
    p = must(addTie(p, ids(p)[0]!, ids(p)[1]!)).project;
    const r = applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[1]! }, splitLyrics('あ'));
    expect(r.ok).toBe(false);
  });

  it('メリスマは直前の音節を延ばし、MusicXML の extend になる', () => {
    const p = melody(4);
    const r = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[0]! }, splitLyrics('あ _ _ い')));
    expect(texts(r.project)).toEqual(['あ', '_', '_', 'い']);
    const xml = exportMusicXml(r.project, { fillBlanks: true }).xml;
    expect(xml).toContain('<text>あ</text><extend type="start"/>');
    expect(xml).toContain('<extend type="continue"/>');
    expect(xml).toContain('<extend type="stop"/>');
  });

  it('個別に _ を入れると、前の音の歌詞（すでに延ばしている場合も）を延ばす', () => {
    let p = melody(4);
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[0]! }, splitLyrics('あ'))).project;
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[1]! }, splitLyrics('_'))).project;
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[2]! }, splitLyrics('_'))).project;
    expect(texts(p)).toEqual(['あ', '_', '_', '·']);
  });

  it('英語の音節区分を前後のハイフンから付け直す', () => {
    let p = melody(3);
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[0]! }, splitLyrics('Al- le- lu'))).project;
    expect(p.lyrics.map((l) => l.syllabic)).toEqual(['begin', 'middle', 'end']);
    // 1音ずつ入れても同じ
    let q = melody(2);
    q = must(applyLyrics(q, { laneId: 'S', verse: 1, startNoteId: ids(q)[0]! }, splitLyrics('Glo-'))).project;
    q = must(applyLyrics(q, { laneId: 'S', verse: 1, startNoteId: ids(q)[1]! }, splitLyrics('ry'))).project;
    expect(q.lyrics.map((l) => l.syllabic)).toEqual(['begin', 'end']);
  });

  it('既存の歌詞の上書きは確認が必要。後続は詰めない', () => {
    let p = melody(3);
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[0]! }, splitLyrics('あ い う'))).project;
    const r = applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[1]! }, splitLyrics('か'));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.needsConfirmation).toBe(true);
    const f = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[1]! }, splitLyrics('か'), { force: true }));
    expect(texts(f.project)).toEqual(['あ', 'か', 'う']);
  });

  it('メリスマの途中を上書きすると延長はそこで切れる', () => {
    let p = melody(4);
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[0]! }, splitLyrics('あ _ _ _'))).project;
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[2]! }, splitLyrics('い'), { force: true })).project;
    expect(texts(p)).toEqual(['あ', '_', 'い', '·']);
  });

  it('番ごとに独立し、他の番は変えない', () => {
    let p = melody(2);
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[0]! }, splitLyrics('あ い'))).project;
    p = must(applyLyrics(p, { laneId: 'S', verse: 2, startNoteId: ids(p)[0]! }, splitLyrics('か き'))).project;
    expect(texts(p, 1)).toEqual(['あ', 'い']);
    expect(texts(p, 2)).toEqual(['か', 'き']);
    expect(exportMusicXml(p, { fillBlanks: true }).xml).toContain('<lyric number="2"><syllabic>single</syllabic><text>か</text>');
  });

  it('歌詞を外す：メリスマの継続音なら延長だけ切る', () => {
    let p = melody(3);
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[0]! }, splitLyrics('あ _ _'))).project;
    p = must(removeLyrics(p, [ids(p)[1]!], 1)).project;
    expect(texts(p)).toEqual(['あ', '·', '·']);
    expect(removeLyrics(p, [ids(p)[2]!], 1).ok).toBe(false);
  });

  it('歌詞は音と一緒に動き、音高の上書きでは変わらない（T06・T11）', () => {
    let p = melody(2);
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[0]! }, splitLyrics('あ'))).project;
    const id = ids(p)[0]!;
    p = must(replacePitch(p, id, parseSpn('B4'))).project;
    p = must(moveEvents(p, [id], rat(4), 0)).project;
    expect(p.lyrics[0]).toMatchObject({ noteId: id, text: 'あ' });
  });

  it('ピアノのレーンには付けない', () => {
    let p = createProject({ piano: true });
    p = must(insertEvent(p, { laneId: 'PR', onset: rat(0), duration: rat(1), pitch: parseSpn('C5') })).project;
    const id = laneEvents(p, 'PR')[0]!.id;
    expect(planLyrics(p, { laneId: 'PR', verse: 1, startNoteId: id }, splitLyrics('あ'))).toContain('歌詞を付けません');
  });

  it('テキスト記法で往復する（メリスマ・ハイフン・2番）', () => {
    let p = melody(4);
    p = must(applyLyrics(p, { laneId: 'S', verse: 1, startNoteId: ids(p)[0]! }, splitLyrics('Glo- ry _ to'))).project;
    p = must(applyLyrics(p, { laneId: 'S', verse: 2, startNoteId: ids(p)[0]! }, splitLyrics('は る の ひ'))).project;
    const text = serializeNotation(p).text;
    const back = parseNotation(text).project;
    expect(texts(back, 1)).toEqual(texts(p, 1));
    expect(texts(back, 2)).toEqual(texts(p, 2));
  });
});

describe('歌詞入力（セッション）', () => {
  it('歌詞モードに入ると最初の発音を選び、Enter で次へ進む', () => {
    let s = S.createSession(melody(3));
    s = S.setMode(s, 'lyric').session;
    const first = S.lyricTarget(s)!;
    expect(first.id).toBe(ids(s.history.present)[0]);
    s = S.enterLyric(s, 'は').session;
    expect(S.lyricTarget(s)!.id).toBe(ids(s.history.present)[1]);
    s = S.enterLyric(s, 'る の').session; // 複数音節は順に割当
    expect(texts(s.history.present)).toEqual(['は', 'る', 'の']);
    // 最後の音のあとは最後の音にとどまる
    expect(S.lyricTarget(s)!.id).toBe(ids(s.history.present)[2]);
    // Undo は1回の入力単位
    s = S.undo(s).session;
    expect(texts(s.history.present)).toEqual(['は', '·', '·']);
  });

  it('空文字は今の音の歌詞を外す。番の切替で別の番に入る', () => {
    let s = S.createSession(melody(2));
    s = S.setMode(s, 'lyric').session;
    s = S.enterLyric(s, 'あ').session;
    s = S.lyricStep(s, -1).session;
    s = S.enterLyric(s, '').session;
    expect(texts(s.history.present)).toEqual(['·', '·']);
    s = S.setLyricVerse(s, 2).session;
    s = S.enterLyric(s, 'か').session;
    expect(texts(s.history.present, 2)).toEqual(['か', '·']);
  });

  it('上書きは確認を返し、force で実行', () => {
    let s = S.createSession(melody(2));
    s = S.setMode(s, 'lyric').session;
    s = S.enterLyric(s, 'あ').session;
    s = S.lyricStep(s, -1).session;
    const r = S.enterLyric(s, 'か');
    expect(r.confirm).toBeTruthy();
    s = S.enterLyric(s, 'か', true).session;
    expect(texts(s.history.present)).toEqual(['か', '·']);
  });

  it('声部切替は同じ時刻以降の最初の発音を選ぶ', () => {
    let p = melody(2);
    p = must(insertEvent(p, { laneId: 'A', onset: rat(1), duration: rat(1), pitch: parseSpn('A4') })).project;
    let s = S.createSession(p);
    s = S.setMode(s, 'lyric').session;
    s = S.lyricStep(s, 1).session;
    s = S.setLyricLane(s, 'A').session;
    expect(S.lyricTarget(s)!.laneId).toBe('A');
  });
});
