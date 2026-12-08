import type { Rational } from './rational';
import type { Pitch } from './pitch';

export type Id = string;

/** 記譜音価。denominator=4 が四分音符。v1 は 32分音符まで（docs/spec-review.md A-5）。 */
export interface WrittenDuration {
  readonly denominator: 1 | 2 | 4 | 8 | 16 | 32;
  readonly dots: 0 | 1 | 2;
}

interface EventBase {
  readonly id: Id;
  readonly laneId: Id;
  /** 曲頭からの絶対時刻（四分音符=1）。小節オフセットは導出する。 */
  readonly onset: Rational;
  /** 実時間長（四分音符=1）。 */
  readonly duration: Rational;
  /** ユーザーが明示した記譜音価（連符・付点/タイの選択時のみ）。通常は導出。 */
  readonly written?: WrittenDuration;
  readonly tupletIds?: readonly Id[];
}

export interface NoteEvent extends EventBase {
  readonly kind: 'note';
  readonly pitch: Pitch;
  /** ピアノ重音：同じレーン・同時刻・同音価の note を結ぶ。 */
  readonly chordGroupId?: Id;
}

export interface RestEvent extends EventBase {
  readonly kind: 'rest';
  readonly measureRest?: boolean;
}

/** 未入力はイベント不在で表す（RestEvent ではない）。 */
export type MusicEvent = NoteEvent | RestEvent;

export type ClefKind = 'treble' | 'treble8vb' | 'bass';

export interface Lane {
  readonly id: Id;
  readonly partId: Id;
  /** 表示名（S, A, T, B, 右手, 左手, S.1 …） */
  readonly name: string;
  /** パート内の譜表番号（1始まり）。手と譜表は同一視しない。 */
  readonly staff: number;
  /** MusicXML の voice 番号。 */
  readonly voice: number;
  readonly clef: ClefKind;
  /** 初回の鍵盤表示中心・相対入力の初音参照。 */
  readonly referencePitch: Pitch;
  /** 任意の声域（超過は警告のみ）。 */
  readonly range?: { readonly low: Pitch; readonly high: Pitch };
  /** 歌詞レイヤーを持つか（ピアノは原則 false）。 */
  readonly lyrics: boolean;
}

export interface Part {
  readonly id: Id;
  readonly name: string;
  readonly kind: 'voice' | 'piano';
  readonly staves: number;
}

export interface Meter {
  readonly beats: number;
  readonly beatType: 1 | 2 | 4 | 8 | 16 | 32;
  /** 拍グループ（例 6/8 → [3,3]、7/8 → [2,2,3]）。単位は beatType。 */
  readonly groups?: readonly number[];
}

export interface KeySignature {
  /** 調号の ♯ 数（負は ♭）。 */
  readonly fifths: number;
  readonly mode: 'major' | 'minor';
}

/**
 * 小節定義。meter/key は変化する小節にのみ記録し、それ以外は直前を継承する。
 * length は弱起・不完全小節の実時間長（拍子から計算される長さを上書き）。
 */
export interface MeasureDef {
  readonly meter?: Meter;
  readonly key?: KeySignature;
  readonly length?: Rational;
  readonly rehearsal?: string;
  readonly tempo?: number;
}

export interface TieEdge {
  readonly from: Id;
  readonly to: Id;
  /** true: 小節線や記譜不能長のために変換器が作る自動タイ（正規モデルには通常現れない）。 */
  readonly auto?: boolean;
}

export interface SlurSpan {
  readonly id: Id;
  readonly start: Id;
  readonly end: Id;
}

export type Syllabic = 'single' | 'begin' | 'middle' | 'end';

export interface Lyric {
  readonly verse: number;
  readonly noteId: Id;
  readonly text: string;
  readonly syllabic: Syllabic;
  /** メリスマの継続先（発音が変わる後続音）。 */
  readonly extendTo?: readonly Id[];
}

export interface ProjectMetadata {
  readonly title: string;
  readonly composer: string;
}

export interface Project {
  readonly schemaVersion: number;
  readonly revision: number;
  readonly metadata: ProjectMetadata;
  /** 初期テンポ（四分音符 BPM）。 */
  readonly tempo: number;
  readonly parts: readonly Part[];
  /** 表示順。 */
  readonly lanes: readonly Lane[];
  /** 1小節目から順。最初の要素は meter と key を必ず持つ。 */
  readonly measures: readonly MeasureDef[];
  readonly events: Readonly<Record<Id, MusicEvent>>;
  readonly ties: readonly TieEdge[];
  readonly slurs: readonly SlurSpan[];
  readonly lyrics: readonly Lyric[];
}

export const SCHEMA_VERSION = 1;
