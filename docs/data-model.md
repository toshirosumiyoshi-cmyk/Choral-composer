# データモデル（schemaVersion 3）

定義の正本は [src/domain/types.ts](../src/domain/types.ts)。ここでは不変条件と設計判断をまとめる。

## 時間

- 時刻・長さは既約有理数 `Rational = [分子, 分母]`、四分音符 = 1（[rational.ts](../src/domain/rational.ts)）。
- 分母は正、すべて `Number.isSafeInteger` 範囲。超過は `RationalError`。浮動小数点は表示・再生のみ。
- イベントは**絶対時刻**のみを持つ。小節の開始位置・小節内オフセットは `computeMeasures` で導出し、二重に保存しない。

## 音高

- `Pitch = {step, alter(-2..2), octave}`（ド4 = 中央ハ = MIDI 60）。綴りを保存し、MIDI 番号は導出。
- 異名同音変換は `respell`（再生音高を保ったまま step を変える。オクターブ境界も処理）。
- 移動ドで入力した音も、最終的にこの実音表現で保存する。

## Project

| フィールド | 内容 |
|---|---|
| `schemaVersion`, `revision` | 形式の版／編集ごとに +1（Undo 履歴の commit で付与） |
| `parts` | 合唱は1声部1パート、ピアノは1パート2譜表 |
| `lanes` | 表示順。`staff`・`voice` を持ち、手と譜表を同一視しない |
| `measures` | 1小節目から順。拍子・調は変化した小節にのみ記録。`length` で弱起・不完全小節 |
| `events` | ID → `NoteEvent | RestEvent`。**未入力はイベント不在**、休符は明示イベント |
| `ties` | 方向付き辺 `{from, to, auto?}`。`auto` は変換器が作る記譜用タイ |
| `slurs` | `{id, start, end}` 音符ID |
| `lyrics` | `{verse, noteId, text, syllabic, extendTo?}`。音符IDに付属するので音符と一緒に動く |
| `tuplets`（v2） | `{id, laneId, onset, duration, actual, normal}`。枠の実長が `duration`、中の音は書かれた長さ × normal/actual で鳴る。所属する音は `tupletIds` を持つ |
| `harmonies`（v2） | `{id, time, label, chord?}`。`chord`（度数・七・転回形・和音種・適用先・借用）は和音入力で付く構造化情報。手入力のラベルは `label` のみ |
| `directions`（v3） | `{id, time, kind, value, target, end?}`。`kind` は `dynamic`（ppp〜fff・sf 等）・`wedge`（`crescendo`/`diminuendo`、`end` 必須）・`words`（文字の指示。D.C./D.S./Fine/To Coda は再生で解釈）・`pedal`（`end` 必須）・`segno`・`coda`。`target` は `'all'` かレーンID |
| `measures[i]`（v3） | `repeatStart?`、`repeatEnd?`（回数 2〜10）、`ending?`（"1"・"1,2"）、`rehearsal?`、`tempo?` |
| レーン ID（v3） | 追加レーン（divisi・独立 voice）は `<基本ID>.<n>`。同じパート・譜表の voice を使う |
| `NoteEvent.marks`（v2/v3） | アーティキュレーション：accent / staccato / tenuto / marcato / fermata / breath、v3 で caesura / trill / arpeggio |

## 不変条件（`validateProject` が検査）

1. イベントIDは辞書キーと一致し、存在するレーンに属する。
2. `onset ≥ 0`、`duration > 0`、終端は曲末以内。
3. 同じレーン内でイベントは重ならない。例外：同じ `chordGroupId`・同時刻・同音価の音符（ピアノ重音）。
4. タイは同じレーン・時間的に隣接・同じ綴りの音符同士。
5. 歌詞は音符にのみ付き、タイの継続音には付かない。同じ音・同じ番に重複しない。
6. 第1小節は拍子と調を持つ。
7. 連符（v2）：比は 1..32、入れ子なし、1小節に収まり、同じレーンで重ならない。`tupletIds` の参照先が存在し、所属する音は枠の中にあり、枠の中の音は必ず所属している。書かれた長さが記譜できること。
8. 和声ラベル・記号の時刻は曲の範囲内（`end` は開始より後で曲末以内）。強弱の値は既定の一覧（ppp〜fff、sf・sfz・fp など。`DYNAMICS`）、`target` は `'all'` か存在するレーン。

## 保存形式

```json
{ "format": "choral-composer", "schemaVersion": 3, "savedAt": "…", "project": { … } }
```

v1 → v2 の移行は `tuplets`・`harmonies`・`directions` に空配列を補うだけ（既存データは変えない）。v2 → v3 はデータの変更なし（追加フィールドはすべて省略可能。v2 の強弱は v3 の `dynamic` と同じ形）。

読み込みは「移行（`MIGRATIONS`）→ 構造チェック → `validateProject`」。失敗時は例外を投げ、現在のデータは変更しない。
