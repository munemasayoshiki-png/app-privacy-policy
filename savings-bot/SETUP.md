# SETUP.md — n8n Cloud 設定手順

所要時間: 30〜45 分。必要なもの: n8n Cloud アカウント、Google アカウント、OpenAI API キー（従量課金）。

> **費用が発生する操作について**: 手順 5-3（Workflow B の手動実行）と手順 6（有効化）から OpenAI API の
> 従量課金が始まります。実行前に OpenAI の管理画面で利用上限（Usage limits）を設定してください。

## 1. Google スプレッドシートを用意する

どちらかの方法で作成します。

**方法 A（推奨）: Apps Script で自動作成**

1. Google ドライブで空のスプレッドシートを作成（名前は任意。例: `節約情報ボット`）。
2. メニュー「拡張機能」→「Apps Script」を開き、`templates/setup-sheets.gs` の内容を貼り付けて保存。
3. 関数 `setupSavingsBot` を選んで「実行」→ 権限を承認。
   - `items / sources / settings / errors / run_log / cost_log` シートと見出し、`sources`・`settings` の初期値、
     `status` 列の入力規則（プルダウン）、`review_queue`・`post_queue` ビューが作られます。
   - 既存のシートがある場合は不足している見出しだけを追加し、データは削除・上書きしません。

**方法 B: xlsx をインポート**

1. `templates/savings_bot_template.xlsx` を Google ドライブにアップロードし、「Google スプレッドシートとして保存」。
2. `review_queue` / `post_queue` シートの A2 セルに `templates/views.json` の `formula` を貼り付け。

最後に、スプレッドシートの URL `https://docs.google.com/spreadsheets/d/<ここ>/edit` の `<ここ>` を
**スプレッドシート ID** として控えます。

## 2. n8n Cloud に認証情報を登録する

n8n の左メニュー「Credentials」→「Add credential」。**名前を下記のとおりにすると、インポート時に自動で紐づきます。**

| 種類 | 名前 | 設定 |
|---|---|---|
| Google Sheets OAuth2 API | `Google Sheets account` | 「Sign in with Google」で、手順 1 のスプレッドシートにアクセスできるアカウントを連携 |
| OpenAI | `OpenAi account` | API Key に OpenAI のキー（https://platform.openai.com/api-keys）。Organization ID は任意 |

API キーはワークフロー JSON には含まれていません。n8n の Credentials だけに保存されます。

## 3. ワークフローをインポートする

「Workflows」→ 右上「…」/「Import from File」で、次の 4 ファイルを 1 つずつインポートします。

1. `workflows/E_error_logger.json`（先にインポート）
2. `workflows/A_collect.json`
3. `workflows/B_analyze.json`
4. `workflows/C_approval.json`

各ワークフローで次を行い、保存します。

1. **Config** ノードを開き、`spreadsheet_id` の `PASTE_YOUR_SPREADSHEET_ID` を手順 1 の ID に置き換える。
2. Google Sheets ノード・`OpenAI Extract` ノードに認証情報の警告が出ている場合は、手順 2 の認証情報を選択。
3. 右上「…」→「Settings」→ **Error Workflow** に `Savings E - Error Logger` を選択（A・B・C のみ）。
   タイムゾーンは `Asia/Tokyo` 設定済みです。

## 4. 設定を確認する（`settings` シート）

| key | 既定値 | 確認ポイント |
|---|---|---|
| `openai_model` | `gpt-5-mini` | 利用可能なモデル名に変更可（例: `gpt-4.1-mini`） |
| `price_input_per_1m_usd` / `price_output_per_1m_usd` | 0.25 / 2.0 | **OpenAI の最新の価格表で必ず確認**。費用計算に使用 |
| `monthly_budget_jpy` | 1000 | AI 費用の月次上限。到達すると B は AI を呼びません |
| `max_items_per_run` | 10 | B の 1 回あたりの評価件数 |
| `usd_jpy` | 155 | 為替レート |

その他の項目は `templates/settings.csv` の説明列を参照してください。

## 5. 動作確認（手動実行）

1. **Workflow A** を開いて「Execute workflow」。
   - `items` シートに `未評価` の行が追加されること、`run_log` に 1 行追加されることを確認。
   - 取得失敗があれば `errors` シートと `sources` の `last_error` に記録されます。
   - もう一度実行しても、同じ記事が重複登録されないことを確認できます（取得間隔内なら取得自体をスキップ）。
2. 初回の費用を抑えるため、`settings` の `max_items_per_run` を一時的に `1` にする。
3. **Workflow B** を「Execute workflow」（**OpenAI API の課金が発生します。目安 1 件 1〜3 円**）。
   - `items` の行が `承認待ち` / `要確認` / `却下` などに変わり、`post_text` に投稿案が入ること、
     `cost_log` に費用が記録されることを確認。
4. **Workflow C** を「Execute workflow」。`run_log` に件数と今月の AI 費用が記録されます。
5. `max_items_per_run` を元に戻す。

## 6. 有効化

A・B・C を「Active」（公開）にします。E は有効化不要です（Error Workflow として呼ばれます）。

| ワークフロー | スケジュール（日本時間） |
|---|---|
| A 情報収集 | 2 時間ごと（毎時 5 分） |
| B AI 分析 | 3 時間ごと（毎時 20 分） |
| C 承認管理 | 毎日 7:10 |

## 7. 運用費用の目安

| 項目 | 目安 | 備考 |
|---|---|---|
| n8n Cloud | 実行回数: A 約 360 + B 約 240 + C 約 30 = **月 約 630 回** | 契約プランの月間実行数の上限内か確認 |
| OpenAI API | 1 件あたり 約 1〜3 円（gpt-5-mini、本文 1.2 万文字上限の場合） | `monthly_budget_jpy` で上限管理。実績は `cost_log` |
| Google スプレッドシート | 無料 | API 呼び出しは 1 実行あたり数回 |

スケジュールを変えると実行回数が変わります（例: B を 6 時間ごとにすると月 約 120 回）。

## 8. うまくいかないとき

| 症状 | 確認すること |
|---|---|
| `The resource you are requesting could not be found` | Config の `spreadsheet_id`、シート名（`items` 等）が正しいか |
| `Column names were updated` / 列が見つからない | 見出し行がテンプレートと一致しているか（`setupSavingsBot` を再実行すると不足列を追加） |
| B で全件 `エラー`（`OpenAI APIエラー`） | OpenAI 認証情報、残高、モデル名、`errors` シートの内容 |
| B で `出力がトークン上限で途切れた` | `openai_max_completion_tokens` を増やす（推論モデルは推論トークンも含む） |
| 何も追加されない | `sources` の `enabled` が `TRUE` か、`last_fetched_at` から `fetch_interval_hours` 経過しているか |

詳細は OPERATIONS.md を参照してください。
