import { computeMeasures, measureAt, totalLength } from './measures';
import { eventEnd, laneEvents, overlaps } from './project';
import { eq, gt, isPositive, isRational, lt } from './rational';
import { isAlter, isStep, pitchEquals } from './pitch';
import { DIRECTION_KINDS, MARKS, SCHEMA_VERSION, type Id, type Project } from './types';
import { tupletProblems } from './tuplets';

export type IssueSeverity = 'error' | 'warning';

export interface Issue {
  readonly severity: IssueSeverity;
  readonly code: string;
  readonly message: string;
  readonly eventId?: Id;
  readonly laneId?: Id;
  readonly measure?: number;
}

/**
 * 正規モデルの構造検証。編集途中の未入力（空欄）はエラーにしない。
 * MusicXML 出力前の「全活動voiceが埋まっているか」の検証は別関数（Phase 2）。
 */
export function validateProject(p: Project): Issue[] {
  const issues: Issue[] = [];
  const err = (code: string, message: string, extra: Partial<Issue> = {}) =>
    issues.push({ severity: 'error', code, message, ...extra });

  if (p.schemaVersion !== SCHEMA_VERSION) err('schema', `未対応の schemaVersion: ${p.schemaVersion}`);
  const first = p.measures[0];
  if (!first || !first.meter || !first.key) {
    err('measure.first', '第1小節に拍子と調が必要です');
    return issues;
  }
  const measures = computeMeasures(p);
  const end = totalLength(measures);

  const partIds = new Set(p.parts.map((x) => x.id));
  const laneIds = new Set<Id>();
  for (const l of p.lanes) {
    if (laneIds.has(l.id)) err('lane.duplicate', `レーンIDが重複しています: ${l.id}`, { laneId: l.id });
    laneIds.add(l.id);
    if (!partIds.has(l.partId)) err('lane.part', `存在しないパートです: ${l.partId}`, { laneId: l.id });
  }

  for (const [key, e] of Object.entries(p.events)) {
    const at = { eventId: e.id, laneId: e.laneId, measure: measureAt(measures, e.onset)?.number };
    if (key !== e.id) err('event.id', `イベントIDが辞書キーと一致しません: ${key}`, at);
    if (!laneIds.has(e.laneId)) err('event.lane', `存在しないレーンです: ${e.laneId}`, at);
    if (!isRational(e.onset) || !isRational(e.duration)) {
      err('event.rational', '時刻・長さが既約有理数ではありません', at);
      continue;
    }
    if (lt(e.onset, [0, 1])) err('event.onset', '開始時刻が負です', at);
    if (!isPositive(e.duration)) err('event.duration', '長さが0以下です', at);
    if (gt(eventEnd(e), end)) err('event.end', '曲の終わりを越えています', at);
    if (e.kind === 'note') {
      if (!isStep(e.pitch.step) || !isAlter(e.pitch.alter) || !Number.isInteger(e.pitch.octave))
        err('event.pitch', '音高が不正です', at);
    }
  }

  // レーン内の重なり（重音グループの同時刻・同音価は許可）
  for (const lane of p.lanes) {
    const evs = laneEvents(p, lane.id);
    for (let i = 0; i < evs.length; i++) {
      for (let j = i + 1; j < evs.length; j++) {
        const a = evs[i]!;
        const b = evs[j]!;
        if (!lt(b.onset, eventEnd(a))) break;
        if (!overlaps(a.onset, eventEnd(a), b.onset, eventEnd(b))) continue;
        const chordOk =
          a.kind === 'note' &&
          b.kind === 'note' &&
          a.chordGroupId !== undefined &&
          a.chordGroupId === b.chordGroupId &&
          eq(a.onset, b.onset) &&
          eq(a.duration, b.duration);
        if (!chordOk) err('event.overlap', `同じレーンでイベントが重なっています: ${a.id} / ${b.id}`, { eventId: b.id, laneId: lane.id });
      }
    }
  }

  const tieTargets = new Set<Id>();
  for (const t of p.ties) {
    const a = p.events[t.from];
    const b = p.events[t.to];
    if (!a || !b) {
      err('tie.missing', `タイの端点がありません: ${t.from} → ${t.to}`);
      continue;
    }
    if (a.kind !== 'note' || b.kind !== 'note') err('tie.kind', 'タイは音符同士に限ります', { eventId: a.id });
    else if (!pitchEquals(a.pitch, b.pitch)) err('tie.pitch', 'タイは同じ綴りの同音に限ります', { eventId: a.id });
    if (a.laneId !== b.laneId) err('tie.lane', 'タイは同じレーンに限ります', { eventId: a.id });
    if (!eq(eventEnd(a), b.onset)) err('tie.adjacent', 'タイは時間的に隣接した音に限ります', { eventId: a.id });
    tieTargets.add(t.to);
  }

  for (const s of p.slurs) {
    const a = p.events[s.start];
    const b = p.events[s.end];
    if (!a || !b) err('slur.missing', `スラーの端点がありません: ${s.id}`);
    else if (gt(a.onset, b.onset)) err('slur.order', 'スラーの開始が終了より後です', { eventId: a.id });
  }

  const lyricKeys = new Set<string>();
  for (const l of p.lyrics) {
    const n = p.events[l.noteId];
    if (!n) {
      err('lyric.missing', `歌詞の対象音がありません: ${l.noteId}`);
      continue;
    }
    if (n.kind !== 'note') err('lyric.rest', '休符に歌詞は付けられません', { eventId: n.id });
    if (tieTargets.has(n.id)) err('lyric.tie', 'タイの継続音に新しい歌詞は付けられません', { eventId: n.id });
    if (!Number.isInteger(l.verse) || l.verse < 1) err('lyric.verse', '番号が不正です', { eventId: n.id });
    const k = `${l.noteId}#${l.verse}`;
    if (lyricKeys.has(k)) err('lyric.duplicate', '同じ音・同じ番に歌詞が重複しています', { eventId: n.id });
    lyricKeys.add(k);
    for (const x of l.extendTo ?? []) if (!p.events[x]) err('lyric.extend', `メリスマの継続先がありません: ${x}`, { eventId: n.id });
  }

  for (const t of tupletProblems(p)) err(t.code, t.message, { eventId: t.id });

  for (const h of p.harmonies) {
    if (!isRational(h.time) || lt(h.time, [0, 1]) || !lt(h.time, end)) err('harmony.time', `和声ラベルの位置が不正です: ${h.label}`);
  }
  for (const d of p.directions) {
    if (!isRational(d.time) || lt(d.time, [0, 1]) || !lt(d.time, end)) err('direction.time', `記号の位置が不正です: ${d.value || d.kind}`);
    if (d.target !== 'all' && !laneIds.has(d.target)) err('direction.target', `記号の対象レーンがありません: ${d.target}`);
    if (!DIRECTION_KINDS.includes(d.kind)) err('direction.kind', `未対応の指示です: ${d.kind}`);
    if (d.kind === 'dynamic' && !DYNAMICS.includes(d.value)) err('direction.value', `未対応の強弱記号です: ${d.value}`);
    if (d.kind === 'wedge' && d.value !== 'crescendo' && d.value !== 'diminuendo') err('direction.value', `松葉の種類が不正です: ${d.value}`);
    if (d.kind === 'words' && (d.value.trim() === '' || d.value.length > 60)) err('direction.value', '文字の指示が空か長すぎます');
    if (d.kind === 'wedge' || d.kind === 'pedal') {
      if (!d.end || !isRational(d.end) || !gt(d.end, d.time) || gt(d.end, end)) err('direction.end', `範囲記号の終わりが不正です: ${d.kind}`);
    } else if (d.end) err('direction.end', `この記号は範囲を持ちません: ${d.kind}`);
  }
  measures.forEach((m) => {
    const def = p.measures[m.number - 1];
    if (!def) return;
    if (def.repeatEnd !== undefined && (!Number.isInteger(def.repeatEnd) || def.repeatEnd < 2 || def.repeatEnd > 10))
      err('measure.repeat', `第${m.number}小節：反復回数は 2〜10 です`, { measure: m.number });
    if (def.ending !== undefined && !/^[1-9](,[1-9])*$/.test(def.ending))
      err('measure.ending', `第${m.number}小節：番括弧は「1」「2」「1,2」の形です`, { measure: m.number });
  });
  for (const e of Object.values(p.events)) {
    if (e.kind === 'note' && e.marks?.some((m) => !MARKS.includes(m))) err('event.mark', '未対応の記号があります', { eventId: e.id });
  }

  return issues;
}

/** MusicXML の dynamics 要素として出力できる強弱。 */
export const DYNAMICS: readonly string[] = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sf', 'sfz', 'sffz', 'fp', 'sfp', 'rfz', 'fz'];

export function assertValid(p: Project): void {
  const errors = validateProject(p).filter((i) => i.severity === 'error');
  if (errors.length > 0) throw new Error(errors.map((e) => `[${e.code}] ${e.message}`).join('\n'));
}
