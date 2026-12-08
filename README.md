# 合唱作曲ノート（choral-composer）

合唱（SATB・divisi・ピアノ伴奏付き）とピアノのための作曲・推敲用 Web アプリ。
五線譜の浄書ではなく「音を考える → 置く → 直す」を中断させない操作体系が目的。清書は MusicXML 経由でスコアメーカーに渡す。

仕様の原本：[docs/choral_composer_spec_v1.md](docs/choral_composer_spec_v1.md)。レビューと決定事項は [docs/spec-review.md](docs/spec-review.md)。

## 使い方（開発）

必要なもの：Node.js 20 以降（開発機は v26）、npm。

Windows の PowerShell では `npm` の代わりに `npm.cmd` と打つ（実行ポリシーで npm.ps1 が止められるため）。

```powershell
npm.cmd install
npm.cmd run dev           # http://localhost:5173 （同じ LAN のタブレットからも開ける）
npm.cmd test              # 単体・統合テスト（Vitest）。tests/output/ に検証用 MusicXML を生成
npm.cmd run test:music21  # 公式 XSD による構文検証 ＋ music21 による内容照合（要 .venv）
npm.cmd run typecheck     # 型検査
npm.cmd run build         # 本番ビルド（dist/）
```

Python 検証環境の作り方（初回のみ）：

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install music21 lxml
```

MusicXML 4.0 の XSD は `tests/musicxml/schema/` にローカル固定（W3C 公式リポジトリ v4.0 タグ）。

> 作業フォルダが OneDrive 配下にあるため、`node_modules` の同期で重くなる場合は OneDrive の同期対象から外すか、フォルダを移動してください。

## 公開（GitHub Pages）と iPad での運用

`.github/workflows/deploy.yml` により、GitHub に push するとテスト → ビルド → GitHub Pages へ自動公開される。

初回の手順：

1. GitHub で新しいリポジトリを作る（例：`choral-composer`）。無料プランで Pages を使うには **Public** が必要（公開されるのはアプリのソースとドキュメント。曲のデータは含まれない）。
2. このフォルダで：
   ```powershell
   git remote add origin https://github.com/<ユーザー名>/choral-composer.git
   git push -u origin master
   ```
3. リポジトリの **Settings → Pages → Build and deployment → Source** を **GitHub Actions** にする。
4. **Actions** タブで「Deploy to GitHub Pages」が緑になったら、`https://<ユーザー名>.github.io/choral-composer/` で開ける（失敗したら Actions の「Re-run」）。
5. iPad の Safari でその URL を開き、共有 →「ホーム画面に追加」。以後はホーム画面から起動（オフラインでも可）。

更新：コミットして `git push` するだけ。iPad 側はアプリを開き直すと新しい版に切り替わる（反映されないときは一度閉じてもう一度開く）。

運用上の注意：

- 曲データは端末（ブラウザ）の中だけに保存され、サーバには送られない。iPad と PC の間は自動同期されないので、「保存」で JSON を iCloud Drive / OneDrive に置いて受け渡す。
- 自動保存は開いている1曲のみ。複数の曲は曲ごとに JSON 保存する。
- 清書は「XML出力」→ PC のスコアメーカーで開く。

## 現在の状態（Phase 5 まで実装済み）

| 機能 | 状態 |
|---|---|
| 有理数による時間計算・音高（綴り保持）・小節の導出・構造検証 | ✅ |
| 編集コマンド：挿入、音高上書き、臨時記号、オクターブ、削除（詰めない）、休符化、空欄→休符、分割、結合、タイ、伸縮 | ✅ |
| 範囲操作：移動（ID保持）、左右の伸縮、矩形の範囲選択、コピー/切取/貼付（新ID・関係を再マップ）、範囲削除 | ✅ |
| Undo/Redo（1操作 = 1トランザクション。ドラッグは確定時に1回） | ✅ |
| JSON 保存・読込（schemaVersion・検証つき）、IndexedDB 自動保存・スナップショット | ✅ |
| タイムライン：ブロックのドラッグ移動（衝突は赤、確定時に置換確認）、左右ハンドル、ハサミ（横ドラッグで切断線・両側の長さ表示） | ✅ |
| 横スクロール鍵盤：固定ド／**移動ド**（長調・短調ラ基準／ド基準）、調号音の強調、声部ごとの表示位置記憶 | ✅ |
| 調の変更（入力位置の小節から。既存の実音は変えない） | ✅ |
| 旋律入力・四声縦入力・物理キーボード（A–J / W–I / Z X / Space / Enter 再生 / 矢印 / Ctrl+Z,C,X,V） | ✅ |
| **MusicXML 4.0 出力**：SATB 各1パート＋ピアノ大譜表、テナー記号、小節またぎ・記譜不能長の自動タイ、明示タイ、スラー、歌詞（複数番・メリスマ）、重音、臨時記号の表示判定、全小節休符、調・拍子・テンポ・練習番号 | ✅ XSD・music21 で検証済み |
| 全声部再生：任意位置から／範囲ループ／速度倍率／ミュート・ソロ／再生カーソル | ✅（簡易音色） |
| スコアメーカー ZERO Platinum での読み込み確認（T17） | ✅（Phase 2 の出力で確認。Phase 3 の連符・和声ラベル・強弱は要再確認） |
| **和音入力**：度数・七の和音・転回形・副属・借用 → 四声配置候補（◀▶で切替・試聴・配置して進む） | ✅ |
| **和声警告**：連続5度/8度・並達・交差・間隔・声域・導音重複・ラベル不一致（ON/OFF、該当音を赤枠） | ✅（目安） |
| **連符**（3連・任意 n:m、枠への入力・音の等分・解除）、**スラー**の付け外し、**拍子変更**（この小節から） | ✅ |
| MusicXML 出力の追加：連符、アーティキュレーション・フェルマータ、強弱記号、和声ラベル | ✅ XSD・music21 で検証済み |
| **テキスト記法 v1**：書き出し（正規形）と読み込み（エラー時は変更なし・Undo 可）、`~~` で小節またぎの1音 | ✅ |
| **歌詞入力**（「歌詞」モード）：1音ずつ Enter で次の音へ／まとめて流し込み（割当数・余り・上書きを事前表示）、メリスマ `_`、歌詞なし `*`、英語の音節 `Glo- ry`、複数番、上書きの確認 | ✅ |
| **AI 歌詞連携**（T18）：依頼 JSON（音の ID・音高・位置・長さ・既存歌詞）を作って外部 AI に渡し、返答 JSON を厳密に検査（古い revision・未知 ID・休符・タイの続き・重複・メリスマ先の不整合など）→ 差分を表示して取り込み（Undo 可） | ✅ |
| **divisi・独立 voice**：各声部に S.2 などを追加（同じパートの voice 2〜4）、ピアノは右手2（voice 2）・左手2（voice 6）。音のない小節は出力しない | ✅ XSD 検証済み |
| **ピアノ**：重音の入力（音名を集めて配置）、前の音・和音の複製、伴奏パターン（刻み・分散和音・アルベルティ・ワルツ。和声ラベル、なければ四声から） | ✅ |
| **演奏記号**：アクセント等・ブレス・カエスーラ・トリル・アルペジオ、強弱（全体／声部）、クレッシェンド・ディミヌエンド、文字の指示、ペダル、セーニョ・コーダ | ✅ XSD 検証済み |
| **曲構造**：反復記号（回数）・番括弧・D.C./D.S./Fine/To Coda、**再生も演奏順に従う**。小節ごとのテンポ・練習番号 | ✅ |
| **五線プレビュー**（確認用・OpenSheetMusicDisplay で書き出し XML を描画、初回のみ遅延読み込み） | ✅ |
| **PWA**：ホーム画面に追加・オフライン起動（本番ビルドで service worker が全ファイルを保存） | ✅ |
| 装飾音（前打音・後打音） | ❌ 未対応（spec-review H-1） |

### タブレットでの操作

- 空欄をタップ → 入力位置。音名をタップで配置して前進。
- 音をタップ → 選択（枠線）。選択中の音は **ドラッグで移動**、左右の青いハンドルで伸縮、上の ✂ を横にドラッグして分割（タップで中央を分割）。
- 「▭ 範囲選択」を ON にすると、指でなぞって複数声部の矩形選択（OFF のときは指でスクロール）。マウスは空欄をドラッグするだけで範囲選択。
- 各声部名の M / S でミュート・ソロ。
- 「和音」モード：入力位置を決め、度数などを選んで「配置して進む」。和声行（小節番号の下）をタップするとラベルを直接書ける。
- 「3連」：空欄なら枠を作って続けて音名を入力、音を選んでいればその音を3等分。
- 「歌詞」モード：音をタップして文字を入れ Enter（次の音へ進む）。「はるの」のように続けて書けば1文字ずつ順に入る。`_` でメリスマ、`*` で飛ばす、`"かっ"` のように引用符で囲むと1音にまとめる。番は「番」で切替。
- 「記号・伴奏」で操作バーを開く（横スクロール）。対象は **範囲選択 > 選択した音 > 入力位置（の小節）**。
  - アーティキュレーションは選択した音（重音はまとめて）に付け外し。強弱・文字・𝄋・𝄌 は選択の先頭（入力位置）に、cresc./dim./Ped. は範囲（選択した音の範囲）に置く。「全体／この声部」で対象を切替。
  - 反復開始・反復終了（回数）・番括弧・練習番号・テンポは入力位置の小節に付く。
  - 「重音」を ON にして音名を押して集め（もう一度押すと外れる）「配置」。「前を複製」で前の音・和音を繰り返す。
  - 「伴奏を置く」：選んだパターンで右手・左手を作る（既存の音は確認のうえ置換）。
  - 「＋声部」で対象声部に divisi（S.2 など）を追加。「AI 歌詞…」で依頼 JSON の作成と返答の取り込み。
- 「五線」で楽譜の見た目を確認（編集はタイムラインで）。
- iPad：Safari の共有 →「ホーム画面に追加」でアプリとして起動（本番ビルドを配信したとき）。

## 構成

```
src/
  domain/    純粋TSの音楽モデル（DOM 非依存）：rational, pitch, keys(調・移動ド), durations, measures, types, project, validate,
             tuplets, harmony(和音の綴り・ラベル), voicing(四声配置), harmonyCheck(和声警告), lyrics(歌唱単位の分割)
  commands/  編集コマンド（edit, range, tuplet, harmony, lyrics, lyricsExchange(AI 歌詞), lanes(divisi), piano, symbols）と Undo/Redo 履歴
  notation/  テキスト記法 v1 のパーサと正規形シリアライザ
  editor/    入力コントローラ（カーソル・選択・範囲・入力モード・移動ドの状態遷移）
  musicxml/  MusicXML 4.0 出力（決定的な変換器）
  storage/   JSON 形式と IndexedDB 自動保存
  playback/  再生スケジュール（純粋）と Web Audio プレーヤー、試聴
  ui/        React コンポーネント（Timeline, PitchPanel, ChordPanel, LyricPanel, SymbolBar, AiLyricsDialog, StaffPreview, TextDialog, App）
public/      PWA の manifest・アイコン（scripts/make-icons.mjs で生成）。sw.js はビルド時に vite.config.ts が生成
tests/       Vitest、fixtures/（朝の光：JSON とテキスト記法）、music21/（Python 検証）、musicxml/schema/（公式 XSD）
docs/        仕様レビュー、データモデル、状態遷移、テスト計画
```

依存方向は `ui → editor → commands → domain`。domain に DOM を持ち込まない。

## ドキュメント

- [docs/spec-review.md](docs/spec-review.md) — 仕様レビューと暫定決定
- [docs/data-model.md](docs/data-model.md) — データ型と不変条件
- [docs/state-transitions.md](docs/state-transitions.md) — 入力・選択の状態遷移
- [docs/test-plan.md](docs/test-plan.md) — 受け入れテスト T01–T18 との対応
