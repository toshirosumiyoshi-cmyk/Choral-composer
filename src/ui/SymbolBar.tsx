/**
 * 記号・構造・ピアノ・声部の操作バー（Phase 4/5）。
 * 操作の対象：範囲選択 > 選択した音 > 入力位置（の小節）。
 */
import { useState } from 'react';
import { rat, type Rational } from '../domain/rational';
import { formatPitch, type Pitch } from '../domain/pitch';
import type { Mark, MeasureDef } from '../domain/types';
import { MARK_GLYPHS, MARK_LABELS, type MeasurePatch } from '../commands/symbols';
import { PATTERN_LABELS, type PatternKind } from '../commands/piano';

const DYNAMICS = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sfz', 'sf', 'fp'];
const WORDS = ['rit.', 'a tempo', 'accel.', 'dolce', 'espress.', 'legato', 'D.C. al Fine', 'D.S. al Coda', 'Fine', 'To Coda'];
const UNITS: { label: string; value: Rational }[] = [
  { label: '4分', value: rat(1) },
  { label: '8分', value: rat(1, 2) },
  { label: '16分', value: rat(1, 4) },
  { label: '2分', value: rat(2) },
];

export interface SymbolBarProps {
  measureNumber: number;
  measureDef: MeasureDef;
  stack: boolean;
  stackPitches: readonly Pitch[];
  canRemoveLane: boolean;
  targetLaneName: string;
  onMark(m: Mark): void;
  onPoint(kind: 'dynamic' | 'words' | 'segno' | 'coda', value: string, scope: 'all' | 'lane'): void;
  onSpan(kind: 'wedge' | 'pedal', value: string, scope: 'all' | 'lane'): void;
  onRemoveSymbols(): void;
  onMeasure(patch: MeasurePatch): void;
  onStack(on: boolean): void;
  onPlaceStack(): void;
  onRepeat(full: boolean): void;
  onPattern(pattern: PatternKind, unit: Rational, toEnd: boolean): void;
  onAddLane(): void;
  onRemoveLane(): void;
  onAiLyrics(): void;
  onMessage(m: string): void;
}

export function SymbolBar(p: SymbolBarProps) {
  const [scope, setScope] = useState<'all' | 'lane'>('all');
  const [pattern, setPattern] = useState<PatternKind>('block');
  const [unit, setUnit] = useState(1);
  const [toEnd, setToEnd] = useState(false);
  const def = p.measureDef;

  const askWords = (v: string) => {
    if (v !== '…') return p.onPoint('words', v, scope);
    const t = window.prompt('文字の指示（例：poco rit.、mit Ausdruck）');
    if (t && t.trim()) p.onPoint('words', t.trim(), scope);
  };
  const askRepeatEnd = () => {
    if (def.repeatEnd) return p.onMeasure({ repeatEnd: null });
    const v = window.prompt('反復の回数（2〜10）', '2');
    if (v === null) return;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 2 || n > 10) return p.onMessage('回数は 2〜10 の整数で入力してください');
    p.onMeasure({ repeatEnd: n });
  };
  const askEnding = () => {
    const v = window.prompt('番括弧の番号（例：1、2、1,2）。空にすると外します', def.ending ?? '1');
    if (v === null) return;
    const t = v.replace(/[，、\s]/g, ',').replace(/,+/g, ',').replace(/^,|,$/g, '');
    if (t === '') return p.onMeasure({ ending: null });
    if (!/^[1-9](,[1-9])*$/.test(t)) return p.onMessage('番号は 1〜9 をカンマ区切りで入力してください');
    p.onMeasure({ ending: t });
  };
  const askRehearsal = () => {
    const v = window.prompt('練習番号（例：A、1）。空にすると外します', def.rehearsal ?? '');
    if (v === null) return;
    p.onMeasure({ rehearsal: v.trim() === '' ? null : v.trim() });
  };
  const askTempo = () => {
    const v = window.prompt('この小節からのテンポ（♩=、20〜400）。空にすると外します', def.tempo ? String(def.tempo) : '');
    if (v === null) return;
    if (v.trim() === '') return p.onMeasure({ tempo: null });
    const n = Number(v);
    if (!Number.isFinite(n) || n < 20 || n > 400) return p.onMessage('テンポは 20〜400 で入力してください');
    p.onMeasure({ tempo: Math.round(n) });
  };

  return (
    <div className="toolbar toolbar-sym" aria-label="記号・構造">
      <div className="grp" role="group" aria-label="アーティキュレーション（選択した音）">
        {(Object.keys(MARK_GLYPHS) as Mark[]).map((m) => (
          <button key={m} type="button" className="tool sm sym" title={MARK_LABELS[m]} aria-label={MARK_LABELS[m]} onClick={() => p.onMark(m)}>
            {MARK_GLYPHS[m]}
          </button>
        ))}
      </div>
      <span className="sep" />
      <div className="grp" role="group" aria-label="強弱・指示">
        <select value={scope} onChange={(e) => setScope(e.target.value as 'all' | 'lane')} aria-label="強弱・指示の対象">
          <option value="all">全体</option>
          <option value="lane">この声部</option>
        </select>
        <select value="" onChange={(e) => e.target.value && p.onPoint('dynamic', e.target.value, scope)} aria-label="強弱を置く">
          <option value="">強弱…</option>
          {DYNAMICS.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
        <button type="button" className="tool sm" onClick={() => p.onSpan('wedge', 'crescendo', scope)} title="クレッシェンド（範囲）">cresc.&lt;</button>
        <button type="button" className="tool sm" onClick={() => p.onSpan('wedge', 'diminuendo', scope)} title="ディミヌエンド（範囲）">dim.&gt;</button>
        <button type="button" className="tool sm" onClick={() => p.onSpan('pedal', '', scope)} title="ペダル（範囲・ピアノ）">Ped.</button>
        <select value="" onChange={(e) => e.target.value && askWords(e.target.value)} aria-label="文字の指示を置く">
          <option value="">文字…</option>
          {WORDS.map((w) => (
            <option key={w} value={w}>{w}</option>
          ))}
          <option value="…">自由入力…</option>
        </select>
        <button type="button" className="tool sm" onClick={() => p.onPoint('segno', '', 'all')} aria-label="セーニョ">𝄋</button>
        <button type="button" className="tool sm" onClick={() => p.onPoint('coda', '', 'all')} aria-label="コーダ">𝄌</button>
        <button type="button" className="tool sm danger" onClick={p.onRemoveSymbols}>記号を消す</button>
      </div>
      <span className="sep" />
      <div className="grp" role="group" aria-label={`第${p.measureNumber}小節の構造`}>
        <span className="lbl">第{p.measureNumber}小節</span>
        <button type="button" aria-pressed={!!def.repeatStart} className={`tool sm${def.repeatStart ? ' is-on' : ''}`} onClick={() => p.onMeasure({ repeatStart: def.repeatStart ? null : true })}>𝄆 反復開始</button>
        <button type="button" aria-pressed={!!def.repeatEnd} className={`tool sm${def.repeatEnd ? ' is-on' : ''}`} onClick={askRepeatEnd}>𝄇 反復終了{def.repeatEnd && def.repeatEnd > 2 ? `×${def.repeatEnd}` : ''}</button>
        <button type="button" aria-pressed={!!def.ending} className={`tool sm${def.ending ? ' is-on' : ''}`} onClick={askEnding}>番括弧{def.ending ? ` ${def.ending}.` : ''}</button>
        <button type="button" aria-pressed={!!def.rehearsal} className={`tool sm${def.rehearsal ? ' is-on' : ''}`} onClick={askRehearsal}>練習番号{def.rehearsal ? ` ${def.rehearsal}` : ''}</button>
        <button type="button" aria-pressed={!!def.tempo} className={`tool sm${def.tempo ? ' is-on' : ''}`} onClick={askTempo}>テンポ{def.tempo ? ` ♩=${def.tempo}` : ''}</button>
      </div>
      <span className="sep" />
      <div className="grp" role="group" aria-label="重音・複製">
        <button type="button" aria-pressed={p.stack} className={`tool sm${p.stack ? ' is-on' : ''}`} onClick={() => p.onStack(!p.stack)}>重音</button>
        {p.stack ? (
          <>
            <span className="lbl stack-list" aria-live="polite">{p.stackPitches.length ? p.stackPitches.map(formatPitch).join('・') : '（音名を押して集める）'}</span>
            <button type="button" className="tool sm is-on" disabled={p.stackPitches.length === 0} onClick={p.onPlaceStack}>配置</button>
          </>
        ) : null}
        <button type="button" className="tool sm" onClick={() => p.onRepeat(false)} title="前の音・和音を今の入力音価で複製">前を複製</button>
        <button type="button" className="tool sm" onClick={() => p.onRepeat(true)} title="前の音・和音を元の長さで複製">（元の長さ）</button>
      </div>
      <span className="sep" />
      <div className="grp" role="group" aria-label="伴奏パターン">
        <select value={pattern} onChange={(e) => setPattern(e.target.value as PatternKind)} aria-label="伴奏パターン">
          {(Object.keys(PATTERN_LABELS) as PatternKind[]).map((k) => (
            <option key={k} value={k}>{PATTERN_LABELS[k]}</option>
          ))}
        </select>
        <select value={unit} onChange={(e) => setUnit(Number(e.target.value))} aria-label="刻みの単位">
          {UNITS.map((u, i) => (
            <option key={u.label} value={i}>{u.label}</option>
          ))}
        </select>
        <label className="toggle">
          <input type="checkbox" checked={toEnd} onChange={(e) => setToEnd(e.target.checked)} />
          曲末まで
        </label>
        <button type="button" className="tool sm" onClick={() => p.onPattern(pattern, UNITS[unit]!.value, toEnd)} title="和声ラベル（なければ四声の和音）から伴奏を作ります">伴奏を置く</button>
      </div>
      <span className="sep" />
      <div className="grp" role="group" aria-label="声部">
        <button type="button" className="tool sm" onClick={p.onAddLane} title="対象声部に divisi・独立 voice を足す">＋声部（{p.targetLaneName}）</button>
        <button type="button" className="tool sm danger" disabled={!p.canRemoveLane} onClick={p.onRemoveLane}>声部を削除</button>
        <button type="button" className="tool sm" onClick={p.onAiLyrics}>AI 歌詞…</button>
      </div>
    </div>
  );
}
