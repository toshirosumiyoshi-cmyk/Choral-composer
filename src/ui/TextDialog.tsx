/**
 * テキスト記法 v1 の書き出し・読み込み（交換・一括入力用）。
 * 読み込みはトランザクション：エラーがあれば今の曲は変えない。成功しても Undo で戻せる。
 */
import { useState } from 'react';
import type { Project } from '../domain/types';
import { NotationParseError, parseNotation, serializeNotation } from '../notation/text';

interface Props {
  project: Project;
  onImport(p: Project, warnings: readonly string[]): void;
  onClose(): void;
}

export function TextDialog({ project, onImport, onClose }: Props) {
  const [initial] = useState(() => serializeNotation(project));
  const [text, setText] = useState(initial.text);
  const [errors, setErrors] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<readonly string[]>(initial.warnings);

  const load = () => {
    try {
      const r = parseNotation(text);
      if (r.warnings.length > 0 && !window.confirm(`次の記法は未対応のため読み込まれません。続けますか？\n\n${r.warnings.join('\n')}`)) {
        setWarnings(r.warnings);
        return;
      }
      onImport(r.project, r.warnings);
    } catch (e) {
      if (e instanceof NotationParseError) setErrors(e.errors.map((x) => (x.line > 0 ? `${x.line}行${x.col}列：${x.message}` : x.message)));
      else setErrors([(e as Error).message]);
    }
  };

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label="テキスト記法">
      <div className="modal">
        <h2>テキスト記法（固定ド・絶対オクターブの正規形）</h2>
        <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label="テキスト" />
        {errors.length > 0 ? (
          <ul className="modal-errors">
            {errors.slice(0, 20).map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        ) : warnings.length > 0 ? (
          <ul className="modal-warnings">
            {warnings.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        ) : (
          <span className="lbl">例：S: Do@5:4 Re:8 Mi:8 3:2{'{'}Fa:8 Sol:8 La:8{'}'} Si:4 ／ 小節をまたぐ音は「~~」で1つの音、「~」はタイ</span>
        )}
        <div className="modal-actions">
          <button type="button" className="tool" onClick={() => void navigator.clipboard?.writeText(text)}>コピー</button>
          <button type="button" className="tool" onClick={() => setText(serializeNotation(project).text)}>今の曲を書き出し直す</button>
          <span style={{ flex: 1 }} />
          <button type="button" className="tool" onClick={onClose}>閉じる</button>
          <button type="button" className="tool is-on" onClick={load}>この内容で読み込む（曲を置き換え）</button>
        </div>
      </div>
    </div>
  );
}
