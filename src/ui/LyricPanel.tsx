/**
 * 歌詞入力パネル（iPad 向け）。
 * - 個別：音をタップ → 文字を入力して Enter（または「確定して次へ」）→ 次の発音へ進む。
 * - まとめて：複数の音節を一度に入れると、選んだ音から順に割り当てる（割当前に件数を表示）。
 * 記法：空白区切り、日本語は1文字1音（拗音はまとまる）、_ でメリスマ、* で歌詞なし、Glo- ry で音節区切り。
 */
import { useState } from 'react';
import type { LyricPlan } from '../commands/lyrics';
import { formatPitch } from '../domain/pitch';
import { versesInUse } from '../domain/lyrics';
import type { Lane, NoteEvent, Project } from '../domain/types';

interface Props {
  project: Project;
  lanes: readonly Lane[];
  target: NoteEvent | null;
  verse: number;
  preview(text: string): LyricPlan | string;
  /** true：適用された（入力欄を空にする）。 */
  onEnter(text: string): boolean;
  onStep(dir: 1 | -1): void;
  onClear(): void;
  onVerse(v: number): void;
  onLane(laneId: string): void;
  measureOf(n: NoteEvent): number;
}

export function LyricPanel({ project, lanes, target, verse, preview, onEnter, onStep, onClear, onVerse, onLane, measureOf }: Props) {
  const [text, setText] = useState('');
  const [bulk, setBulk] = useState(false);
  const verses = versesInUse(project);
  const maxVerse = Math.max(...verses);
  const current = target ? project.lyrics.find((l) => l.noteId === target.id && l.verse === verse) : undefined;
  const plan = text.trim() ? preview(text) : null;
  const multi = plan && typeof plan !== 'string' && plan.placed.length > 1;

  const submit = () => {
    if (onEnter(text)) setText('');
  };

  return (
    <section className="lyric-panel" aria-label="歌詞入力">
      <div className="lp-row">
        <div className="seg" role="radiogroup" aria-label="声部">
          {lanes
            .filter((l) => l.lyrics)
            .map((l) => (
              <button
                key={l.id}
                type="button"
                role="radio"
                aria-checked={target?.laneId === l.id}
                className={`chip${target?.laneId === l.id ? ' is-on' : ''}`}
                onClick={() => onLane(l.id)}
              >
                {l.name}
              </button>
            ))}
        </div>
        <span className="lbl">番</span>
        <select value={verse} onChange={(e) => onVerse(Number(e.target.value))} aria-label="何番の歌詞">
          {Array.from({ length: Math.min(20, maxVerse + 1) }, (_, i) => i + 1).map((v) => (
            <option key={v} value={v}>
              {v}番{verses.includes(v) ? '' : '（新規）'}
            </option>
          ))}
        </select>
        <span className="lp-target">
          {target ? `${measureOf(target)}小節 ${formatPitch(target.pitch)}${current ? `：「${current.text}」` : '：（なし）'}` : '音をタップしてください'}
        </span>
      </div>
      <div className="lp-row">
        <button type="button" className="tool" onClick={() => onStep(-1)} aria-label="前の音">◀</button>
        {bulk ? (
          <textarea
            className="lp-input lp-bulk"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="歌詞をまとめて貼り付け（例：は る の ひ か り _ / Glo- ry to God）"
            aria-label="歌詞（まとめて）"
            spellCheck={false}
          />
        ) : (
          <input
            className="lp-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                submit();
              }
            }}
            enterKeyHint="next"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="歌詞（Enter で確定して次の音へ）"
            aria-label="歌詞"
          />
        )}
        <button type="button" className="tool" onClick={() => onStep(1)} aria-label="次の音">▶</button>
        <button type="button" className="tool lp-go" disabled={!target || !text.trim()} onClick={submit}>
          {multi ? `${(plan as LyricPlan).placed.length}音に割り当て` : '確定して次へ'}
        </button>
      </div>
      <div className="lp-row">
        <button type="button" className="tool" disabled={!target} onClick={() => onEnter('_')} title="直前の音節をこの音まで延ばす">
          ＿ メリスマ
        </button>
        <button type="button" className="tool" disabled={!target} onClick={() => onStep(1)}>飛ばす</button>
        <button type="button" className="tool danger" disabled={!target} onClick={onClear}>歌詞を消す</button>
        <button type="button" aria-pressed={bulk} className={`tool${bulk ? ' is-on' : ''}`} onClick={() => setBulk((b) => !b)}>
          まとめて入力
        </button>
        <span className="lp-plan">
          {typeof plan === 'string'
            ? plan
            : plan
              ? `${plan.placed.length}音に割当${plan.leftover ? `・${plan.leftover}音節が余る` : ''}${plan.overwrite ? `・既存${plan.overwrite}個を上書き` : ''}（残りの発音 ${plan.available}）`
              : '日本語は1文字1音・空白で区切る・_ メリスマ・* 歌詞なし・Glo- ry'}
        </span>
      </div>
    </section>
  );
}
