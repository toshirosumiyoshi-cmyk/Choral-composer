/**
 * AI による歌詞割り付け（T18）。
 * 1) 依頼 JSON を作ってコピー／保存 → 外部の AI に渡す
 * 2) AI の返答（JSON）を貼り付け → 検査 → 取り込み（Undo で戻せる）
 * このアプリは AI に直接接続しない（通信・鍵を持たない）。
 */
import { useMemo, useState } from 'react';
import type { Id, Project } from '../domain/types';
import { applyLyricsResult, buildLyricsRequest, extractJson } from '../commands/lyricsExchange';
import { isPrimaryLane } from '../commands/lanes';

interface Props {
  project: Project;
  verse: number;
  onImport(raw: unknown): boolean;
  onClose(): void;
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function AiLyricsDialog({ project, verse: verse0, onImport, onClose }: Props) {
  const singers = project.lanes.filter((l) => project.parts.find((p) => p.id === l.partId)?.kind !== 'piano');
  const [laneIds, setLaneIds] = useState<Id[]>(() => singers.filter((l) => isPrimaryLane(project, l)).map((l) => l.id));
  const [verse, setVerse] = useState(verse0);
  const [language, setLanguage] = useState('ja');
  const [source, setSource] = useState('');
  const [reply, setReply] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; lines: string[] } | null>(null);

  const request = useMemo(
    () => (laneIds.length ? JSON.stringify(buildLyricsRequest(project, { laneIds, verse, language, sourceText: source }), null, 2) : ''),
    [project, laneIds, verse, language, source],
  );

  const check = (): unknown | null => {
    let raw: unknown;
    try {
      raw = extractJson(reply);
    } catch (e) {
      setStatus({ ok: false, lines: [`JSON として読めません：${(e as Error).message}`] });
      return null;
    }
    const r = applyLyricsResult(project, raw, { force: true });
    if (!r.ok) {
      setStatus({ ok: false, lines: 'errors' in r ? r.errors : [r.error.message] });
      return null;
    }
    const pv = r.preview;
    setStatus({
      ok: true,
      lines: [`第${pv.verse}番・${pv.laneIds.map((id) => project.lanes.find((l) => l.id === id)?.name ?? id).join('、')}：新規 ${pv.added} ／ 変更 ${pv.changed} ／ 削除 ${pv.removed} ／ 同じ ${pv.unchanged}`],
    });
    return raw;
  };

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-label="AI で歌詞を割り付け">
      <div className="modal ai-modal">
        <h2>AI で歌詞を割り付け</h2>
        <section>
          <h3>1. 依頼を作る</h3>
          <div className="row">
            <span className="lbl">声部</span>
            {singers.map((l) => (
              <label key={l.id} className="toggle">
                <input
                  type="checkbox"
                  checked={laneIds.includes(l.id)}
                  onChange={(e) => setLaneIds((ids) => (e.target.checked ? [...ids, l.id] : ids.filter((x) => x !== l.id)))}
                />
                {l.name}
              </label>
            ))}
            <span className="lbl">番</span>
            <select value={verse} onChange={(e) => setVerse(Number(e.target.value))} aria-label="番">
              {[1, 2, 3, 4, 5, 6].map((v) => (
                <option key={v} value={v}>{v}番</option>
              ))}
            </select>
            <span className="lbl">言語</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="言語">
              <option value="ja">日本語</option>
              <option value="en">英語</option>
              <option value="la">ラテン語</option>
              <option value="de">ドイツ語</option>
              <option value="it">イタリア語</option>
            </select>
          </div>
          <textarea className="short" value={source} onChange={(e) => setSource(e.target.value)} placeholder="歌詞の原文（詩）を貼り付け" aria-label="歌詞の原文" />
          <div className="modal-actions">
            <button type="button" className="tool" disabled={!request || !source.trim()} onClick={() => void navigator.clipboard?.writeText(request).then(() => setStatus({ ok: true, lines: ['依頼 JSON をコピーしました。AI に貼り付けて、返答の JSON をこの下に貼ってください'] }))}>
              依頼 JSON をコピー
            </button>
            <button type="button" className="tool" disabled={!request || !source.trim()} onClick={() => download(`${project.metadata.title || 'score'}.lyrics-request.json`, request)}>
              依頼 JSON を保存
            </button>
            <span className="lbl">{laneIds.length === 0 ? '声部を選んでください' : !source.trim() ? '原文を入れてください' : `音 ${JSON.parse(request).lanes.reduce((n: number, l: { notes: unknown[] }) => n + l.notes.length, 0)} 個`}</span>
          </div>
        </section>
        <section>
          <h3>2. 返答を取り込む</h3>
          <textarea value={reply} onChange={(e) => { setReply(e.target.value); setStatus(null); }} placeholder="AI の返答（JSON、前後の文章があっても可）" aria-label="AI の返答" spellCheck={false} />
          {status ? (
            <ul className={status.ok ? 'modal-warnings ok' : 'modal-errors'}>
              {status.lines.slice(0, 20).map((m, i) => (
                <li key={i}>{m}</li>
              ))}
              {status.lines.length > 20 ? <li>ほか {status.lines.length - 20} 件</li> : null}
            </ul>
          ) : null}
          <div className="modal-actions">
            <button type="button" className="tool" disabled={!reply.trim()} onClick={() => void check()}>検査</button>
            <span style={{ flex: 1 }} />
            <button type="button" className="tool" onClick={onClose}>閉じる</button>
            <button
              type="button"
              className="tool is-on"
              disabled={!reply.trim()}
              onClick={() => {
                const raw = check();
                if (raw !== null && onImport(raw)) onClose();
              }}
            >
              取り込む
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
