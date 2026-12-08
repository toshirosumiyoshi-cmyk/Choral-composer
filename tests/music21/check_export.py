"""
MusicXML 出力の検証（仕様 §13 手順1〜3）。

1. tests/output/*.musicxml を公式 XSD（tests/musicxml/schema、ローカル固定版）で構文検証
2. music21 で morning.musicxml を読み、実音・時刻・音価・タイ・歌詞・調/拍子を期待値と比較

使い方:  npm.cmd run test:music21   （先に npm.cmd test で tests/output を生成）
外部エンティティ・ネットワークは解決しない。
"""
from __future__ import annotations

import sys
from fractions import Fraction
from pathlib import Path

from lxml import etree

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "output"
SCHEMA_DIR = ROOT / "musicxml" / "schema"

failures: list[str] = []


def check(cond: bool, msg: str) -> None:
    if not cond:
        failures.append(msg)


def load_schema() -> etree.XMLSchema:
    text = (SCHEMA_DIR / "musicxml.xsd").read_text(encoding="utf-8")
    text = text.replace("http://www.musicxml.org/xsd/xml.xsd", "xml.xsd").replace(
        "http://www.musicxml.org/xsd/xlink.xsd", "xlink.xsd"
    )
    parser = etree.XMLParser(no_network=True, resolve_entities=False, load_dtd=False)
    doc = etree.fromstring(text.encode("utf-8"), parser, base_url=str(SCHEMA_DIR / "musicxml.xsd"))
    return etree.XMLSchema(doc)


def validate_all(schema: etree.XMLSchema) -> None:
    files = sorted(OUT.glob("*.musicxml"))
    check(len(files) > 0, "tests/output に .musicxml がありません（先に npm test を実行）")
    parser = etree.XMLParser(no_network=True, resolve_entities=False, load_dtd=False, dtd_validation=False)
    for f in files:
        doc = etree.parse(str(f), parser)
        if not schema.validate(doc):
            for e in list(schema.error_log)[:5]:
                failures.append(f"XSD {f.name}:{e.line}: {e.message}")
        else:
            print(f"XSD OK  {f.name}")


def check_morning() -> None:
    import music21 as m21

    path = OUT / "morning.musicxml"
    s = m21.converter.parse(str(path))
    parts = list(s.parts)
    # ピアノの2譜表は music21 では PartStaff 2つになる
    check(len(parts) == 6, f"パート数（PartStaff含む）: {len(parts)}")

    sop = parts[0]
    notes = [n for n in sop.flatten().notes]
    got = [(n.pitch.nameWithOctave, Fraction(n.offset), Fraction(n.quarterLength)) for n in notes[:5]]
    want = [
        ("C5", Fraction(0), Fraction(1)),
        ("D5", Fraction(1), Fraction(1, 2)),
        ("E5", Fraction(3, 2), Fraction(1, 2)),
        ("F5", Fraction(2), Fraction(1)),
        ("F5", Fraction(3), Fraction(1)),
    ]
    check(got == want, f"ソプラノ第1小節: {got}")
    check(notes[3].tie is not None and notes[3].tie.type == "start", "ソプラノのタイ開始")
    check(notes[4].tie is not None and notes[4].tie.type == "stop", "ソプラノのタイ終了")
    lyr = [n.lyric for n in notes[:4]]
    check(lyr == ["あ", "さ", "の", "ひ"], f"ソプラノ歌詞1番: {lyr}")
    second = [l.text for l in notes[5].lyrics if l.number == 2]
    check(second == ["Glo"], f"2番歌詞: {second}")
    m3 = [n.pitch.nameWithOctave for n in sop.measure(3).flatten().notes]
    check(m3 == ["F#5", "E5", "D5"], f"ソプラノ第3小節: {m3}")

    ten = parts[2]
    clef = ten.flatten().getElementsByClass(m21.clef.Clef).first()
    check(clef is not None and clef.octaveChange == -1, f"テナー記号: {clef}")

    bass = parts[3]
    bn = [n for n in bass.flatten().notes]
    long = [(n.pitch.nameWithOctave, Fraction(n.offset), Fraction(n.quarterLength), n.tie.type if n.tie else None) for n in bn[2:4]]
    check(
        long == [("C3", Fraction(4), Fraction(4), "start"), ("C3", Fraction(8), Fraction(1), "stop")],
        f"バスの小節またぎ自動タイ: {long}",
    )

    rh = parts[4]
    chords = list(rh.flatten().getElementsByClass(m21.chord.Chord))
    check(len(chords) == 2, f"右手の重音数: {len(chords)}")
    if chords:
        check([p.nameWithOctave for p in chords[0].pitches] == ["C4", "E4", "G4"], f"右手の重音: {chords[0].pitches}")

    ks = list(sop.flatten().getElementsByClass(m21.key.KeySignature))
    check([k.sharps for k in ks] == [0, 1], f"調号: {[k.sharps for k in ks]}")
    ts = list(sop.flatten().getElementsByClass(m21.meter.TimeSignature))
    check([t.ratioString for t in ts] == ["4/4", "3/4"], f"拍子: {[t.ratioString for t in ts]}")

    total = Fraction(sop.highestTime)
    check(total == 11, f"曲の長さ: {total}")
    print("music21 OK  morning.musicxml" if not failures else "music21 NG")


def check_asanohikari() -> None:
    """テキスト記法から読み込んだ仕様 §11.4「朝の光」（連符・強弱・和声ラベル・記号）。"""
    import music21 as m21

    before = len(failures)
    s = m21.converter.parse(str(OUT / "asanohikari.musicxml"))
    sop = list(s.parts)[0]
    m2 = [n for n in sop.measure(2).flatten().notes]
    got = [(n.pitch.nameWithOctave, Fraction(n.offset), Fraction(n.quarterLength)) for n in m2]
    want = [
        ("G4", Fraction(0), Fraction(1, 3)),
        ("A4", Fraction(1, 3), Fraction(1, 3)),
        ("B4", Fraction(2, 3), Fraction(1, 3)),
        ("C5", Fraction(1), Fraction(3, 2)),
        ("D5", Fraction(5, 2), Fraction(1, 2)),
        ("E5", Fraction(3), Fraction(1)),
    ]
    check(got == want, f"ソプラノ第2小節（三連符）: {got}")
    tup = m2[0].duration.tuplets
    check(len(tup) == 1 and tup[0].numberNotesActual == 3 and tup[0].numberNotesNormal == 2, f"三連符の比率: {tup}")
    check(any(isinstance(a, m21.articulations.Accent) for a in m2[5].articulations), "アクセント")
    m3 = [n for n in sop.measure(3).flatten().notes]
    check(any(isinstance(e, m21.expressions.Fermata) for e in m3[2].expressions), "フェルマータ")
    dyn = [d.value for d in sop.flatten().getElementsByClass(m21.dynamics.Dynamic)]
    check(dyn == ["p", "mf"], f"強弱: {dyn}")
    words = [w.content for w in sop.flatten().getElementsByClass(m21.expressions.TextExpression)]
    check(words == ["Ⅰ", "Ⅳ", "Ⅰ"], f"和声ラベル: {words}")
    lyr2 = [l.text for n in m2 for l in n.lyrics if l.number == 2]
    check(lyr2 == ["Glo", "ry", "to", "the", "light"], f"2番歌詞: {lyr2}")
    alto = list(s.parts)[1]
    check(len(alto.flatten().getElementsByClass(m21.dynamics.Dynamic)) == 2, "強弱は全パートに出る")
    print("music21 OK  asanohikari.musicxml" if len(failures) == before else "music21 NG  asanohikari.musicxml")


def main() -> int:
    validate_all(load_schema())
    check_morning()
    check_asanohikari()
    if failures:
        print("\n".join("NG: " + f for f in failures))
        return 1
    print("すべて合格")
    return 0


if __name__ == "__main__":
    sys.exit(main())
