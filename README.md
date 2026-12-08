# 合唱作曲ノート（choral-composer）

合唱（SATB・divisi・ピアノ伴奏付き）とピアノのための作曲・推敲用 Web アプリ。
五線譜の浄書ではなく「音を考える → 置く → 直す」を中断させない操作体系が目的。清書は MusicXML 経由でスコアメーカーに渡す。

仕様の原本：[docs/choral_composer_spec_v1.md](docs/choral_composer_spec_v1.md)。レビューと決定事項は [docs/spec-review.md](docs/spec-review.md)。

## 使い方（開発）

必要なもの：Node.js 20 以降（開発機は v26）、npm。

```powershell
npm install
npm run dev        # http://localhost:5173 （同じ LAN のタブレットからも開ける）
npm test           # 単体・統合テスト（Vitest）
npm run typecheck  # 型検査
npm run build      # 本番ビルド（dist/）
```

> 作業フォルダが OneDrive 配下にあるため、`node_modules` の同期で重くなる場合は OneDrive の同期対象から外すか、フォルダを移動してください。

## 現在の状態（Phase 1）

| 機能 | 状態 |
|---|---|
| 有理数による時間計算・音高（綴り保持）・小節の導出・構造検証 | ✅ |
| 編集コマンド：挿入、音高上書き、臨時記号（絶対設定）、オクターブ、削除（詰めない）、休符化、空欄→休符、分割、結合、タイ、伸縮 | ✅（ドメイン層） |
| Undo/Redo（1操作 = 1トランザクション） | ✅ |
| JSON 保存・読込（schemaVersion・検証つき）、IndexedDB 自動保存・スナップショット | ✅ |
| タイムライン（SATB＋ピアノ2レーン、グリッド、小節線、選択・カーソル表示） | ✅ 試作 |
| 横スクロール鍵盤（固定ド、派生音2段、臨時記号、休符、±8ve、声部ごとの表示位置記憶） | ✅ 試作 |
| 旋律入力・四声縦入力・物理キーボード（A–J / W–U / Z X / Space / 矢印 / Ctrl+Z） | ✅ |
| 単音試聴（簡易オシレーター） | ✅ |
| ドラッグ移動・ハンドル伸縮・ハサミ操作・範囲選択・コピー/貼付 | ⏳ Phase 2 |
| MusicXML 出力・全声部再生 | ⏳ Phase 2 |
| 和音入力・移動ド・和声警告・連符・スラー・テキスト記法 | ⏳ Phase 3 |
| 歌詞・AI連携・divisi・ピアノ重音/独立voice/伴奏パターン | ⏳ Phase 4 |
| 演奏記号・曲構造・五線譜プレビュー・PWA | ⏳ Phase 5 |

## 構成

```
src/
  domain/    純粋TSの音楽モデル（DOM 非依存）：rational, pitch, durations, measures, types, project, validate
  commands/  編集コマンド（純粋関数）と Undo/Redo 履歴
  editor/    入力コントローラ（カーソル・選択・入力モードの状態遷移）
  storage/   JSON 形式と IndexedDB 自動保存
  playback/  試聴
  ui/        React コンポーネント（Timeline, PitchPanel, App）
tests/       Vitest（ドメイン・コマンド・入力コントローラ・保存）
docs/        仕様レビュー、データモデル、状態遷移、テスト計画
```

依存方向は `ui → editor → commands → domain`。domain に DOM を持ち込まない。

## ドキュメント

- [docs/spec-review.md](docs/spec-review.md) — 仕様レビューと暫定決定
- [docs/data-model.md](docs/data-model.md) — データ型と不変条件
- [docs/state-transitions.md](docs/state-transitions.md) — 入力・選択の状態遷移
- [docs/test-plan.md](docs/test-plan.md) — 受け入れテスト T01–T18 との対応
