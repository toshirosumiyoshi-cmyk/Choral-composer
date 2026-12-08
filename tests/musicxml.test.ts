import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { insertEvent } from '../src/commands/edit';
import { createProject } from '../src/domain/project';
import { parseSpn } from '../src/domain/pitch';
import { rat } from '../src/domain/rational';
import { escapeXml, ExportError, exportMusicXml } from '../src/musicxml/export';
import { morningFixture } from './fixtures/morning';
import { keyAlter, keyNameJa, majorTonic, minorTonic } from '../src/domain/keys';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'output');

function save(name: string, xml: string) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, name), xml, 'utf8');
}

const count = (xml: string, re: RegExp) => (xml.match(re) ?? []).length;

describe('調号', () => {
  it('調号の alter と主音', () => {
    expect(keyAlter('F', 1)).toBe(1);
    expect(keyAlter('C', 1)).toBe(0);
    expect(keyAlter('B', -1)).toBe(-1);
    expect(majorTonic(2)).toEqual({ step: 'D', alter: 0 });
    expect(majorTonic(-6)).toEqual({ step: 'G', alter: -1 });
    expect(minorTonic(0)).toEqual({ step: 'A', alter: 0 });
    expect(keyNameJa({ fifths: 3, mode: 'minor' })).toBe('嬰ヘ短調');
  });
});

describe('MusicXML 出力', () => {
  const p = morningFixture();
  const { xml, divisions } = exportMusicXml(p, { fillBlanks: true, date: '2026-12-08' });
  save('morning.musicxml', xml);

  it('ヘッダーと編成', () => {
    expect(xml).toContain('<score-partwise version="4.0">');
    expect(xml).toContain('<work-title>朝の光</work-title>');
    expect(count(xml, /<score-part id=/g)).toBe(5);
    expect(xml).toContain('<staves>2</staves>');
    expect(xml).toContain('<clef-octave-change>-1</clef-octave-change>');
  });
  it('divisions は八分＝2以上（16分を整数で）', () => {
    expect(divisions).toBe(2);
  });
  it('小節をまたぐ音は自動タイで分割', () => {
    // B の C3（5拍）：第2小節に全音符、第3小節に四分音符
    const bass = xml.slice(xml.indexOf('<part id="P_B">'), xml.indexOf('</part>', xml.indexOf('<part id="P_B">')));
    expect(count(bass, /<tie type="start"\/>/g)).toBe(1);
    expect(count(bass, /<tie type="stop"\/>/g)).toBe(1);
  });
  it('明示タイ・スラー・歌詞・エスケープ', () => {
    const sop = xml.slice(xml.indexOf('<part id="P_S">'), xml.indexOf('</part>', xml.indexOf('<part id="P_S">')));
    expect(count(sop, /<tied type="start"\/>/g)).toBe(1);
    expect(sop).toContain('<slur type="start" number="1"/>');
    expect(sop).toContain('<slur type="stop" number="1"/>');
    expect(sop).toContain('<lyric number="2"><syllabic>begin</syllabic><text>Glo</text></lyric>');
    expect(sop).toContain('<extend type="start"/>');
    expect(sop).toContain('<lyric number="1"><extend type="stop"/></lyric>');
    expect(sop).toContain('light &amp; &quot;sun&quot;');
  });
  it('ピアノの重音・backup・全小節休符', () => {
    const pf = xml.slice(xml.indexOf('<part id="P_PF">'));
    expect(count(pf, /<chord\/>/g)).toBe(4);
    expect(count(pf, /<backup>/g)).toBe(3);
    expect(pf).toContain('<rest measure="yes"/>');
  });
  it('拍子・調の変更、練習番号、テンポ', () => {
    expect(xml).toContain('<key><fifths>1</fifths><mode>major</mode></key>');
    expect(xml).toContain('<time><beats>3</beats><beat-type>4</beat-type></time>');
    expect(xml).toContain('<rehearsal>A</rehearsal>');
    expect(xml).toContain('<sound tempo="72"/>');
  });
  it('調号内のファ♯には臨時記号を付けない', () => {
    const sop = xml.slice(xml.indexOf('<part id="P_S">'), xml.indexOf('</part>', xml.indexOf('<part id="P_S">')));
    const m3 = sop.slice(sop.indexOf('<measure number="3"'));
    expect(m3).toContain('<step>F</step><alter>1</alter>');
    expect(m3).not.toContain('<accidental>');
  });
  it('出力は決定的', () => {
    expect(exportMusicXml(p, { fillBlanks: true, date: '2026-12-08' }).xml).toBe(xml);
  });
});

describe('空欄と記譜不能な長さ', () => {
  it('空欄があり fillBlanks=false ならエラー、true なら休符で補完', () => {
    const p0 = createProject({ measures: 1 });
    const r = insertEvent(p0, { laneId: 'S', onset: rat(1), duration: rat(1), pitch: parseSpn('C5') });
    if (!r.ok) throw new Error();
    expect(() => exportMusicXml(r.project)).toThrow(ExportError);
    const out = exportMusicXml(r.project, { fillBlanks: true });
    expect(out.filledBlanks).toBe(2);
    save('blanks.musicxml', out.xml);
  });
  it('臨時記号：同じ小節内の同音には再表示しない、ナチュラルで取り消す', () => {
    let p = createProject({ measures: 1 });
    for (const [i, n] of ['F#4', 'F#4', 'F4', 'F#5'].entries()) {
      const r = insertEvent(p, { laneId: 'S', onset: rat(i), duration: rat(1), pitch: parseSpn(n) });
      if (!r.ok) throw new Error(r.error.message);
      p = r.project;
    }
    const { xml } = exportMusicXml(p);
    const accs = [...xml.matchAll(/<accidental>(\w+)<\/accidental>/g)].map((m) => m[1]);
    expect(accs).toEqual(['sharp', 'natural', 'sharp']);
    save('accidentals.musicxml', xml);
  });
  it('XML 特殊文字のエスケープ', () => {
    expect(escapeXml(`a<b>&"'\u0001`)).toBe('a&lt;b&gt;&amp;&quot;&apos;');
  });
});
