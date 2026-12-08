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
| T08 | 結合・タイ・スラーの区別 | 🔶 結合/タイ ✅、XML の tie/tied・slur 出力 ✅、スラー入力 UI は Phase 3 |
| T09 | 四声縦入力・和音配置 | 🔶 縦入力 ✅、和音配置は Phase 3 |
| T10 | 連符・複付点・5連符の厳密な合計 | 🔶 有理数の厳密さは ✅、連符の UI と XML は Phase 3 |
| T11 | 範囲コピー・移動 | ✅ `phase2.test.ts`（ID保持の移動、新IDのコピー、タイ・歌詞の再マップ、範囲外関係の切断、衝突の確認） |
| T12 | 歌詞 | ⏳ Phase 4 |
| T13 | ピアノ重音と独立voice | 🔶 重音・2譜表・backup の XML 出力は ✅（music21 照合）。入力 UI と独立voiceは Phase 4 |
| T14 | 拍子変更 | ⏳ Phase 3 |
| T15 | JSON 往復・Undo/Redo | ✅ `session.test.ts` / `commands.test.ts` |
| T16 | 物理キーボードと IME、タッチ | 🔶 キーの割り当てとガードは実装済み。e2e は Phase 2 |
| T17 | スコアメーカー実機 | ⏳ ZERO Platinum で `tests/output/morning.musicxml` を読み込んで照合（ユーザー作業） |
| T18 | 外部AIの歌詞JSON拒否 | ⏳ Phase 4 |

## 方針

- すべてのコマンドテストで、結果が `validateProject` を通ることを確認する。
- バグ修正時は再現テストを先に追加する（回帰防止）。
- 仕様の fixture（§11.4「朝の光」）はテキストパーサー実装時（Phase 3）に `tests/fixtures/` へ置く。
