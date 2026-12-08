import { describe, expect, it } from 'vitest';
import { add, cmp, div, floorTo, format, mul, parse, rat, RationalError, sub } from '../src/domain/rational';
import { enharmonicSpellings, formatPitch, midi, nearestPitch, parseSpn, respell } from '../src/domain/pitch';
import { decomposeDuration, rationalToWritten, writtenToRational } from '../src/domain/durations';
import { computeMeasures, meterLength } from '../src/domain/measures';
import { createProject } from '../src/domain/project';
import { validateProject } from '../src/domain/validate';

describe('Rational', () => {
  it('約分と符号正規化', () => {
    expect(rat(6, 8)).toEqual([3, 4]);
    expect(rat(3, -6)).toEqual([-1, 2]);
    expect(rat(0, 5)).toEqual([0, 1]);
  });
  it('四則演算は厳密', () => {
    // 三連八分3つ = 1拍
    const t8 = mul(rat(1, 2), rat(2, 3));
    expect(add(add(t8, t8), t8)).toEqual([1, 1]);
    // 5連十六分 ×5 = 1拍
    const q5 = mul(rat(1, 4), rat(4, 5));
    let sum = rat(0);
    for (let i = 0; i < 5; i++) sum = add(sum, q5);
    expect(sum).toEqual([1, 1]);
    expect(sub(rat(1), rat(1, 3))).toEqual([2, 3]);
    expect(div(rat(3, 2), rat(1, 2))).toEqual([3, 1]);
    expect(cmp(rat(2, 3), rat(3, 5))).toBe(1);
  });
  it('安全範囲を超えるとエラー', () => {
    expect(() => mul(rat(2 ** 40), rat(2 ** 20))).toThrow(RationalError);
    expect(() => rat(1, 0)).toThrow(RationalError);
  });
  it('文字列変換と吸着', () => {
    expect(format(rat(3, 2))).toBe('3/2');
    expect(parse('3/2')).toEqual([3, 2]);
    expect(floorTo(rat(7, 8), rat(1, 4))).toEqual([3, 4]);
  });
});

describe('Pitch（T02 異名同音の綴り保持）', () => {
  it('ド4 = MIDI 60', () => {
    expect(midi(parseSpn('C4'))).toBe(60);
  });
  it('ド♯とレ♭は同じ音高だが別の綴り', () => {
    const cs = parseSpn('C#4');
    const db = parseSpn('Db4');
    expect(midi(cs)).toBe(midi(db));
    expect(cs).not.toEqual(db);
    expect(formatPitch(cs)).toBe('ド♯4');
    expect(formatPitch(db)).toBe('レ♭4');
  });
  it('オクターブ境界：シ♯3 ↔ ド4、ド♭4 ↔ シ3', () => {
    expect(respell(parseSpn('B#3'), 'C')).toEqual(parseSpn('C4'));
    expect(respell(parseSpn('C4'), 'B')).toEqual(parseSpn('B#3'));
    expect(respell(parseSpn('Cb4'), 'B')).toEqual(parseSpn('B3'));
    expect(respell(parseSpn('B3'), 'C')).toEqual(parseSpn('Cb4'));
    expect(midi(parseSpn('B#3'))).toBe(60);
    expect(midi(parseSpn('Cb4'))).toBe(59);
  });
  it('綴り替えできない場合は null', () => {
    expect(respell(parseSpn('C4'), 'F')).toBeNull();
    expect(enharmonicSpellings(parseSpn('C4')).map(formatPitch)).toEqual(['ド4', 'レ𝄫4', 'シ♯3']);
  });
  it('最寄りの音高（同距離は低い方）', () => {
    expect(nearestPitch('E', 0, parseSpn('C4'))).toEqual(parseSpn('E4'));
    expect(nearestPitch('A', 0, parseSpn('C4'))).toEqual(parseSpn('A3'));
    // ド4 から ファ♯：上 F#4(+6) と下 F#3(-6) が同距離 → 低い方
    expect(nearestPitch('F', 1, parseSpn('C4'))).toEqual(parseSpn('F#3'));
  });
});

describe('音価', () => {
  it('付点・複付点', () => {
    expect(writtenToRational({ denominator: 4, dots: 1 })).toEqual([3, 2]);
    expect(writtenToRational({ denominator: 4, dots: 2 })).toEqual([7, 4]);
    expect(rationalToWritten(rat(3, 4))).toEqual({ denominator: 8, dots: 1 });
  });
  it('記譜可能な長さへの分解・不能な長さの検出', () => {
    expect(decomposeDuration(rat(5, 4))).toEqual([
      { denominator: 4, dots: 0 },
      { denominator: 16, dots: 0 },
    ]);
    expect(decomposeDuration(rat(1, 3))).toBeNull();
  });
});

describe('小節', () => {
  it('拍子による長さと開始位置の導出', () => {
    expect(meterLength({ beats: 6, beatType: 8 })).toEqual([3, 1]);
    const ms = computeMeasures({
      measures: [
        { meter: { beats: 4, beatType: 4 }, key: { fifths: 0, mode: 'major' }, length: rat(1) },
        {},
        { meter: { beats: 3, beatType: 4 } },
        {},
      ],
    });
    expect(ms.map((m) => m.start)).toEqual([
      [0, 1],
      [1, 1],
      [5, 1],
      [8, 1],
    ]);
    expect(ms[0]!.isPickup).toBe(true);
  });
  it('新規プロジェクトは検証を通る', () => {
    expect(validateProject(createProject({ piano: true }))).toEqual([]);
  });
});
