# テスト計画

| 層 | 手段 | 場所 |
|---|---|---|
| ドメイン・コマンド・入力コントローラ・保存 | Vitest（Node、IndexedDB は fake-indexeddb） | `tests/*.test.ts` |
| MusicXML 構文 | 公式 XSD（ローカル固定版）＋ lxml（ネットワーク・外部エンティティ無効） | `tests/musicxml/schema/`, `tests/music21/check_export.py` |
| MusicXML 意味 | Python music21 で読み込み、実音・時刻・音価・タイ・歌詞・調/拍子・重音を比較 | `tests/music21/check_export.py` |
| ブラウザ操作（タッチ・キーボード・IME） | Playwright（Phase 2） | `tests/e2e/` |
| スコアメーカー実機 | 代表 fixture を手動で読み込み、照合表を作る | `docs/compat/` |

## 受け入れテストとの対応

| ID | 内容 | 現状 |
|---|---|---|
| T01 | 音名の連続タップ・前進 | ✅ `session.test.ts` |
| T02 | 異名同音の綴り保持・オクターブ境界 | ✅ `domain.test.ts` |
| T03 | 鍵盤の横スワイプ・声部切替で誤入力なし | 🔶 タップ取消は実装済み。e2e は Phase 2 |
| T04 | 固定ド/移動ド | ✅ `phase2.test.ts`（ニ長調のミ＝ファ♯、切替で実音不変、短調ラ/ド基準） |
| T05 | 削除で後続不変 | ✅ `commands.test.ts` |
| T06 | 選択後の音名で音高だけ更新 | ✅ `commands.test.ts` / `session.test.ts` |
| T07 | グリッド切断・量子化なし | ✅ 分割の総音価不変（テスト）＋ハサミ UI（ブラウザ確認）。e2e 自動化は未 |
| T08 | 結合・タイ・スラーの区別 | ✅ 結合/タイ/スラーのコマンドと XML 出力、スラーの付け外し UI（`phase3.test.ts`・ブラウザ確認） |
| T09 | 四声縦入力・和音配置 | ✅ 縦入力、和音の綴り（副属・借用・短調の導音）、四声配置候補の決定性と声域、配置コマンド（`phase3.test.ts`） |
| T10 | 連符・複付点・5連符の厳密な合計 | ✅ 3連・5連の作成/等分/解除、枠をまたぐ編集の拒否、移動・貼付、`time-modification`/`tuplet` 出力（`phase3.test.ts`・music21） |
| T11 | 範囲コピー・移動 | ✅ `phase2.test.ts`（ID保持の移動、新IDのコピー、タイ・歌詞の再マップ、範囲外関係の切断、衝突の確認） |
| T12 | 日本語・英語・複数番・メリスマ | ✅ `lyrics.test.ts`（分割規則、休符・タイ継続音を飛ばす、extend start/continue/stop、音節区分の付け直し、番の独立、上書き確認、テキスト往復、セッションの前進と Undo）・ブラウザ確認 |
| T13 | ピアノ重音と独立voice | ✅ 重音・2譜表・backup（music21 照合）、重音入力・前の複製・伴奏パターン、divisi/独立 voice の追加・削除と `<forward>` 出力（`phase45.test.ts`・XSD・ブラウザ確認） |
| T14 | 拍子変更 | ✅ 実時刻の保持、小節線をまたぐ音の確認、連符がまたぐ場合の拒否（`phase3.test.ts`・ブラウザ確認） |
| T15 | JSON 往復・Undo/Redo | ✅ `session.test.ts` / `commands.test.ts` |
| T16 | 物理キーボードと IME、タッチ | 🔶 キーの割り当てとガードは実装済み。e2e は Phase 2 |
| T17 | スコアメーカー実機 | ✅ `morning.musicxml`（2026-12-08 ユーザー確認）。⏳ 連符・和声ラベル・強弱を含む `asanohikari.musicxml` は要確認 |
| — | 和声警告 | ✅ 連続5度/8度・反行・並達・交差・間隔・導音重複・ラベル不一致（`phase3.test.ts`） |
| — | テキスト記法 v1 | ✅ §11.4 fixture の読込・music21 照合、正規形の往復（2 fixture）、`~~` の結合、エラー位置、未対応記法の警告 |
| T18 | 外部AIの歌詞JSON拒否 | ✅ `phase45.test.ts`（形式・版・古い revision・未知ID・休符・タイの続き・重複・メリスマ先の不整合を拒否し曲を変えない、差分の確認、取り込みと Undo）・ブラウザ確認 |
| — | 演奏記号・曲構造 | ✅ 記号・強弱・松葉・ペダル・文字・𝄋𝄌・反復・番括弧の XML 出力（`symbols.musicxml`・`endings.musicxml` を XSD 検証）、演奏順（反復・番括弧・D.C. al Fine・D.S. al Coda）、再生音量、テキスト往復（`phase45.test.ts`） |

## 方針

- すべてのコマンドテストで、結果が `validateProject` を通ることを確認する。
- バグ修正時は再現テストを先に追加する（回帰防止）。
- 仕様の fixture（§11.4「朝の光」）は `tests/fixtures/asanohikari.txt`。出力は `tests/output/asanohikari.musicxml`。
