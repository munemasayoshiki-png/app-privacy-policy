# ARCHITECTURE.md — システム設計

## 1. 全体像

```
                ┌──────────────────────── n8n Cloud ─────────────────────────┐
 RSS / API ───▶ │ Workflow A 情報収集（2時間ごと）                              │
                │   sources読込 → 取得 → 解析・正規化 → フィルタ → 重複排除       │──▶ items（未評価）
                │                                                              │    errors / run_log / sources
                │ Workflow B AI分析（3時間ごと）                                 │
 記事・公式 ───▶ │   未評価選択(予算内) → robots.txt → 本文 → OpenAI抽出           │──▶ items（承認待ち/要確認/却下/期限切れ/エラー）
 OpenAI API ◀──▶│   → 根拠検証 → 公式ページ照合 → 採点 → 投稿案                   │    cost_log / errors / run_log
                │                                                              │
                │ Workflow C 承認管理（毎日 7:10）                               │
                │   期限切れ → 承認ガード → 重複投稿防止 → エラー再試行 → 集計      │──▶ items / run_log
                │                                                              │
                │ Workflow E エラー記録（A/B/C が停止したとき）                    │──▶ errors
                └──────────────────────────────────────────────────────────────┘
                                         ▲            │
                          人間が承認・編集 │            ▼ review_queue / post_queue（数式ビュー）
                                 Google スプレッドシート
                                         │
                                         ▼ 人間が手動で X に投稿 → status=投稿済み
```

## 1b. 無料版（Google Apps Script）

n8n の代わりに、スプレッドシートに紐づく Apps Script が同じ処理を実行します（`apps-script/Code.gs`）。

| n8n 版 | Apps Script 版 |
|---|---|
| Schedule Trigger | 時間主導型トリガー（メニュー「自動実行を開始」で作成） |
| HTTP Request ノード | `UrlFetchApp`（Shift_JIS / EUC-JP も自動判定して読める） |
| Google Sheets ノード | `SpreadsheetApp`（`'` を付けて数式・日付への自動変換を防止。更新は渡した列だけ） |
| OpenAI（HTTP + 認証情報） | Gemini `generateContent`（既定）または OpenAI。キーはスクリプト プロパティ |
| Code ノード | `scripts/nodes/*.js` の `run()` を同じ順序で呼ぶ（`scripts/gas/main.js`） |
| Error Workflow | 例外を `errors` に記録して再送出（Google から失敗通知メール） |

Gemini には OpenAI 形式のリクエストを変換して送り（`scripts/lib/gemini.js`）、応答も OpenAI 形式に戻すため、
検証・採点以降の処理は共通です。Apps Script の 1 回 6 分制限に対しては 4.5 分で打ち切り、
Gemini の回数制限（HTTP 429）では残りを「未評価」のまま次回に回します（エラーにしない）。

## 2. 設計方針

| 方針 | 実装 |
|---|---|
| 情報の正確性を最優先 | AI は抽出のみ。数値は本文の引用で検証し、計算・採点はプログラム。公式未確認は上限 74 点＋要確認 |
| 捏造の防止 | 引用が本文にない値・本文リンクにない URL を破棄。投稿の一言要約も数値・誇張表現を検査 |
| 人間の承認なしに投稿しない | 自動処理は「承認済み」「投稿済み」を設定しない。承認者名必須、承認後の本文変更を検知して差し戻し |
| 規約遵守 | robots.txt を毎回確認、取得間隔、User-Agent 明示、本文は保存しない |
| 低コスト | キーワード一次選別、1 回の評価件数上限、月次予算、gpt-5-mini、投稿文はテンプレート生成（追加の AI 呼び出しなし） |
| 保守性 | ロジックは `scripts/lib` の純粋関数。Code ノードにはビルド時に埋め込むので、テストしたコード＝デプロイされるコード |
| 冪等性 | `dedup_key`（正規化 URL）・`item_id` で重複登録を防止。B は「未評価」だけ処理、更新は `item_id` 一致で上書き |

## 3. ディレクトリ構成

```
savings-bot/
├── workflows/            n8n インポート用 JSON（ビルド生成物。直接編集しない）
│   ├── A_collect.json
│   ├── B_analyze.json
│   ├── C_approval.json
│   └── E_error_logger.json
├── scripts/
│   ├── lib/              ロジック本体（Node でも n8n Code ノードでも動く。require 以外の外部依存なし）
│   ├── nodes/            各 Code ノードの処理（run(ctx, L, options)）
│   ├── build-workflows.js  lib + nodes をバンドルして workflows/*.json を生成
│   ├── build-prompts.js    prompts/ を lib/prompts_data.js に埋め込み
│   ├── build-templates.js  templates/ を生成
│   ├── build_xlsx.py       templates/*.csv → .xlsx（任意）
│   ├── validate-workflows.js  ワークフロー JSON の構造検証
│   └── check-sources.js    情報源の実取得テスト
├── prompts/              AI 抽出プロンプト・JSON スキーマ・投稿ガイドライン
├── templates/            スプレッドシートのテンプレート（CSV / Apps Script / xlsx）
├── config/sources.json   情報源の初期定義
└── tests/                自動テスト（node:test）
```

## 4. Code ノードの仕組み

n8n Cloud の Code ノードは外部モジュールを `require` できず、サンドボックスには `URL` クラスも
ありません（n8n 2.x のタスクランナーで確認）。そのため:

- `scripts/lib/*.js` は標準の JavaScript 組み込み機能だけを使う（URL 解析も自前）。
- `build-workflows.js` が必要なモジュールを小さな CommonJS ローダーごと jsCode に埋め込む。
- 各ノードは `run(ctx, L, options)` を実装し、`ctx.input`（入力）、`ctx.node(name)`（他ノードの出力）、
  `ctx.now` を受け取る。同じ関数を Node.js のテストから直接呼べる。

### HTTP ノードとの対応付け

n8n の HTTP Request ノードは入力 1 件につき 1 件を同じ順序で出力するため、
「直前の Code ノードの出力 i 番目」と「HTTP ノードの出力 i 番目」を対応付けます（件数不一致なら例外）。
取得不要な項目は `url` を空にし、HTTP ノードを意図的に失敗させて（`onError: continueRegularOutput`）
後段で判定します。これにより IF 分岐やマージを使わずに済み、件数・順序がずれません。

## 5. データモデル（Google スプレッドシート）

| シート | 主キー | 内容 |
|---|---|---|
| `items` | `item_id` | 情報 1 件 = 1 行。ステータス・評価・投稿文・承認情報・根拠 |
| `sources` | `source_id` | 情報源の定義と最終取得状況 |
| `settings` | `key` | 設定値（モデル、予算、換算率、投稿設定など） |
| `errors` | — | 取得失敗・AI エラー・ワークフロー停止の記録 |
| `run_log` | — | 各ワークフローの実行サマリー |
| `cost_log` | — | AI 呼び出しごとのトークン数と推定費用 |
| `review_queue` | — | 承認待ち・要確認を点数順に表示する数式ビュー |
| `post_queue` | — | 承認済み（投稿待ち）を表示する数式ビュー |

列の定義は `scripts/lib/sheets.js` が唯一の定義元です。書き込みは `cellFormat: RAW`
（記事タイトルが `=` で始まっても数式として解釈されない）、列にないキーは無視します。

### ステータス遷移

```
未評価 ──B──▶ 承認待ち ──人間──▶ 承認済み ──人間が X に投稿──▶ 投稿済み
   │            │  ▲                 │
   │            │  └─C(承認者なし・本文変更・文字数超過・重複)─┘
   │            └─人間──▶ 却下
   ├──B──▶ 要確認 ──人間が確認して──▶ 承認待ち / 承認済み / 却下
   ├──B──▶ 却下（節約情報ではない・重複キャンペーン）
   ├──B/C──▶ 期限切れ（終了日経過）
   └──B──▶ エラー ──C(再試行回数内)──▶ 未評価
```

## 6. 将来の X API 連携

初期版は手動投稿です。X API を追加する場合は、投稿ワークフローの直前で必ず
`canAutoPost(row)`（`scripts/lib/approval.js`）を通してください。次をすべて満たす行だけが投稿可能です。

- `status = 承認済み`、`approved_by` が入力済み
- `approved_text_hash` が現在の `post_text` のハッシュと一致（承認後に本文が変わっていない）
- 重み付き文字数 ≤ 280、`posted_at` が空、終了日を過ぎていない

投稿後は `status=投稿済み`・`posted_at`・`posted_url` を記録し、同じキャンペーンは
`dup_post_window_days` 日間再投稿されません。
