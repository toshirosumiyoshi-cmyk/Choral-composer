/**
 * 五線プレビュー（確認用・編集不可）。書き出す MusicXML をそのまま OpenSheetMusicDisplay で描く。
 * ライブラリは初回表示時に遅延読み込みする（起動を重くしない）。空欄は休符として仮に補う。
 */
import { useEffect, useRef, useState } from 'react';
import type { Project } from '../domain/types';
import { ExportError, exportMusicXml } from '../musicxml/export';

interface Props {
  project: Project;
  onClose(): void;
}

type Osmd = import('opensheetmusicdisplay').OpenSheetMusicDisplay;

export function StaffPreview({ project, onClose }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const osmd = useRef<Osmd | null>(null);
  const [status, setStatus] = useState('五線を準備しています…');
  const [zoom, setZoom] = useState(0.8);

  useEffect(() => {
    let cancelled = false;
    // 編集が続くあいだは描き直さない（少し待ってから）
    const t = window.setTimeout(async () => {
      let xml: string;
      try {
        xml = exportMusicXml(project, { fillBlanks: true }).xml;
      } catch (e) {
        setStatus(e instanceof ExportError ? `表示できません：${e.problems[0]?.message ?? e.message}` : `表示できません：${(e as Error).message}`);
        return;
      }
      try {
        if (!osmd.current) {
          const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
          if (cancelled || !host.current) return;
          osmd.current = new OpenSheetMusicDisplay(host.current, { autoResize: true, backend: 'svg', drawTitle: true, drawPartNames: true, drawingParameters: 'compacttight' });
        }
        await osmd.current.load(xml);
        if (cancelled) return;
        osmd.current.zoom = zoom;
        osmd.current.render();
        setStatus('');
      } catch (e) {
        if (!cancelled) setStatus(`五線の描画に失敗しました：${(e as Error).message}`);
      }
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [project, zoom]);

  return (
    <section className="staff" aria-label="五線プレビュー">
      <div className="staff-bar">
        <span className="lbl">五線プレビュー（確認用。空欄は休符で表示）</span>
        <button type="button" className="tool sm" onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.1).toFixed(2)))} aria-label="縮小">－</button>
        <button type="button" className="tool sm" onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.1).toFixed(2)))} aria-label="拡大">＋</button>
        <span style={{ flex: 1 }} />
        <span className="lbl" role="status">{status}</span>
        <button type="button" className="tool sm" onClick={onClose}>閉じる</button>
      </div>
      <div className="staff-body" ref={host} />
    </section>
  );
}
