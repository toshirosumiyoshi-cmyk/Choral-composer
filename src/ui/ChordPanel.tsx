/**
 * 和音入力パネル：度数・七の和音・転回形・和音種・副属/借用を選び、四声の配置候補を確認して「配置」。
 * ピアノの重音入力（Phase 4）とは別物。
 */
import { defaultQualities, MEMBER_NAMES, ROMAN, SEVENTH_LABELS, TRIAD_LABELS } from '../domain/harmony';
import { keyNameJa } from '../domain/keys';
import { formatPitch, FIXED_DO_NAMES, ALTER_SYMBOLS } from '../domain/pitch';
import type { ChordSpec, SeventhQuality, TriadQuality } from '../domain/types';
import type { VoiceAssign } from '../domain/voicing';
import type { ChordPreview, EditorState } from '../editor/session';

interface Props {
  editor: EditorState;
  preview: ChordPreview;
  onChord(patch: Partial<ChordSpec>): void;
  onAssign(voice: 0 | 1 | 2, a: VoiceAssign): void;
  onCandidate(n: number): void;
  onPlace(): void;
  onListen(): void;
}

const INVERSIONS = ['基本形', '第1転回', '第2転回', '第3転回'];

export function ChordPanel({ editor, preview, onChord, onAssign, onCandidate, onPlace, onListen }: Props) {
  const c = editor.chord;
  const n = preview.candidates.length;
  const idx = Math.min(editor.chordCandidate, Math.max(0, n - 1));
  const cand = preview.candidates[idx];
  const pickDegree = (degree: number) => onChord({ degree, ...defaultQualities(preview.key, degree, !!c.appliedTo && c.appliedTo !== 1) });
  const tones = preview.tones?.map((t) => `${FIXED_DO_NAMES[t.step]}${ALTER_SYMBOLS[t.alter]}`).join('・') ?? '（綴れません）';
  const voices = ['S', 'A', 'T', 'B'];

  return (
    <section className="chord-panel" aria-label="和音入力">
      <div className="cp-row">
        <span className="lbl">{keyNameJa(preview.key)}</span>
        <div className="seg" role="radiogroup" aria-label="度数">
          {ROMAN.map((r, i) => (
            <button key={r} type="button" role="radio" aria-checked={c.degree === i + 1} className={`chip cp-degree${c.degree === i + 1 ? ' is-on' : ''}`} onClick={() => pickDegree(i + 1)}>
              {r}
            </button>
          ))}
        </div>
        <button type="button" aria-pressed={c.seventh} className={`chip${c.seventh ? ' is-on' : ''}`} onClick={() => onChord({ seventh: !c.seventh })}>
          七の和音
        </button>
      </div>
      <div className="cp-row">
        <span className="lbl">転回形</span>
        <div className="seg" role="radiogroup" aria-label="転回形">
          {INVERSIONS.slice(0, c.seventh ? 4 : 3).map((label, i) => (
            <button key={label} type="button" role="radio" aria-checked={c.inversion === i} className={`chip${c.inversion === i ? ' is-on' : ''}`} onClick={() => onChord({ inversion: i })}>
              {label}
            </button>
          ))}
        </div>
        <span className="lbl">和音種</span>
        {c.seventh ? (
          <select value={c.seventhQuality} onChange={(e) => onChord({ seventhQuality: e.target.value as SeventhQuality })} aria-label="七の和音の種類">
            {(Object.keys(SEVENTH_LABELS) as SeventhQuality[]).map((q) => (
              <option key={q} value={q}>{SEVENTH_LABELS[q]}</option>
            ))}
          </select>
        ) : (
          <select value={c.triad} onChange={(e) => onChord({ triad: e.target.value as TriadQuality })} aria-label="三和音の種類">
            {(Object.keys(TRIAD_LABELS) as TriadQuality[]).map((q) => (
              <option key={q} value={q}>{TRIAD_LABELS[q]}</option>
            ))}
          </select>
        )}
        <span className="lbl">適用先</span>
        <select
          value={c.appliedTo ?? 1}
          onChange={(e) => {
            const v = Number(e.target.value);
            onChord({ appliedTo: v === 1 ? undefined : v, ...defaultQualities(preview.key, c.degree, v !== 1) } as Partial<ChordSpec>);
          }}
          aria-label="副属和音の適用先"
        >
          <option value={1}>なし</option>
          {ROMAN.slice(1).map((r, i) => (
            <option key={r} value={i + 2}>{`/${r}`}</option>
          ))}
        </select>
        <button type="button" aria-pressed={!!c.borrowed} className={`chip${c.borrowed ? ' is-on' : ''}`} onClick={() => onChord({ borrowed: !c.borrowed })}>
          同主調から借用
        </button>
      </div>
      <div className="cp-row">
        <span className="cp-tones">
          {preview.label}：{tones}
        </span>
        <div className="cp-preview">
          {voices.slice(0, 4).map((v, i) => (
            <div key={v} className="cp-voice">
              <span className="lbl">{v}</span>
              <b>{cand?.pitches[i] ? formatPitch(cand.pitches[i]!) : cand ? '休' : '—'}</b>
              {i < 3 ? (
                <select
                  value={String(editor.chordAssign[i as 0 | 1 | 2])}
                  onChange={(e) => {
                    const val = e.target.value;
                    onAssign(i as 0 | 1 | 2, val === 'auto' || val === 'rest' ? val : (Number(val) as 0 | 1 | 2 | 3));
                  }}
                  aria-label={`${v} の構成音`}
                >
                  <option value="auto">自動</option>
                  {(preview.tones ?? []).map((t) => (
                    <option key={t.member} value={t.member}>{MEMBER_NAMES[t.member]}</option>
                  ))}
                  <option value="rest">休符</option>
                </select>
              ) : (
                <span className="lbl">{MEMBER_NAMES[Math.min(c.inversion, (preview.tones?.length ?? 3) - 1)]}</span>
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="cp-row">
        <button type="button" className="tool" disabled={n === 0 || idx === 0} onClick={() => onCandidate(idx - 1)} aria-label="前の候補">◀</button>
        <span className="lbl">候補 {n === 0 ? 0 : idx + 1} / {n}</span>
        <button type="button" className="tool" disabled={idx >= n - 1} onClick={() => onCandidate(idx + 1)} aria-label="次の候補">▶</button>
        <span className="cp-notes">{cand && cand.notes.length > 0 ? `注意：${cand.notes.join('、')}` : cand ? '目安の問題なし' : '声域内の候補がありません'}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="tool" disabled={!cand} onClick={onListen}>試聴</button>
        <button type="button" className="tool cp-place" disabled={!cand || !editor.cursor} onClick={onPlace}>
          配置して進む
        </button>
      </div>
    </section>
  );
}
