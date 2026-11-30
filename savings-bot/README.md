# 節約情報ボット（AI節約情報収集・評価・X投稿案生成システム）

日本国内の節約・お得情報を RSS / 公式 API から自動収集し、AI で条件を抽出、プログラムで
**実質節約額・時間対効果・利用しやすさ・リスク・鮮度** を 100 点満点で評価して、
X（旧Twitter）向けの投稿案を Google スプレッドシートに作ります。**投稿は人間が承認してから手動で行います。**

2 つの版があり、中身のロジック（収集・検証・採点・投稿案・承認管理）は同じコードです。

| 版 | 動かす場所 | AI | 毎月の費用 | 手順 |
|---|---|---|---|---|
| **無料版（おすすめ）** | Google Apps Script（スプレッドシート内） | Gemini API 無料枠（OpenAI も可） | 原則 0 円 | [SETUP_APPS_SCRIPT.md](SETUP_APPS_SCRIPT.md) |
| n8n 版 | n8n Cloud | OpenAI API | n8n の月額 + AI の従量課金 | [SETUP.md](SETUP.md) |

- データ管理・承認: Google スプレッドシート
- 補助プログラム・テスト: JavaScript（Node.js 18+、外部依存なし）

## 特長

- **捏造防止**: AI が出した数値・日付は、取得本文からの「一字一句の引用」に含まれている場合だけ採用。
  本文に存在しない URL は破棄し、アクセスもしません。
- **公式情報で照合**: メディア記事は発見用途とし、記事内リンクから公式ページを特定して金額・終了日を照合。
  照合できないものは「要確認」かつ 74 点上限（自動で高評価にしない）。
- **お金の計算に正直**: 期間限定ポイントは 0.7 円換算、抽選は期待値 0 円、継続課金・手数料を差し引き、
  「キャンペーンのために新たに買う人」は別シナリオで評価（不要な買い物を節約として扱わない）。
- **人間の承認が必須**: 自動処理は「承認済み」「投稿済み」を設定しない。承認者名が必須で、
  承認後に本文を変えると自動で差し戻し。将来 X API を追加する場合のガード関数 `canAutoPost` も用意。
- **規約遵守**: 毎回 robots.txt を確認、取得間隔、User-Agent の明示、記事本文は保存しない。
- **低コスト**: 無料版は月 0 円。キーワードの一次選別、優先度順の評価、1 日の件数上限、月次予算の日割り、費用を `cost_log` に記録。
- **冪等**: 何度再実行しても重複登録・重複評価しない。

## クイックスタート（無料版）

1. Gemini の API キーを作る（無料）。
2. スプレッドシートの「拡張機能 → Apps Script」に `apps-script/Code.gs` を貼り付けて保存。
3. メニュー「節約ボット」→ ① 初期設定 → ② APIキー設定 → 今すぐ情報収集 → 今すぐAI分析。
4. `review_queue` シートで確認し、`承認済み` + `approved_by` を入力 → X に手動投稿 → `投稿済み`。

詳しくは [SETUP_APPS_SCRIPT.md](SETUP_APPS_SCRIPT.md)。n8n 版は [SETUP.md](SETUP.md)。

日々の運用は [OPERATIONS.md](OPERATIONS.md) を参照してください。

## ドキュメント

| ファイル | 内容 |
|---|---|
| [SETUP_APPS_SCRIPT.md](SETUP_APPS_SCRIPT.md) | 無料版（Apps Script + Gemini）の設定手順 |
| [SETUP.md](SETUP.md) | n8n 版の設定手順、費用の目安 |
| [OPERATIONS.md](OPERATIONS.md) | 日常の承認作業、障害対応、再実行・一時停止 |
| [ARCHITECTURE.md](ARCHITECTURE.md) | システム設計、データモデル、ステータス遷移、X API 連携時の設計 |
| [SOURCES.md](SOURCES.md) | 情報源一覧（取得確認済み）、取得方法、規約への配慮、追加方法 |
| [SCORING.md](SCORING.md) | お得度評価ロジック、捏造防止の検証、配点 |
| [PROGRESS.md](PROGRESS.md) | 開発進捗、テスト結果、残課題 |
| [prompts/](prompts/) | AI 抽出プロンプト・JSON スキーマ・投稿ガイドライン |

## 成果物

| パス | 内容 |
|---|---|
| `apps-script/Code.gs` | **無料版**: スプレッドシートの Apps Script に貼り付ける 1 ファイル（ビルド生成物） |
| `workflows/A_collect.json` | Workflow A：情報収集（2 時間ごと） |
| `workflows/B_analyze.json` | Workflow B：AI 分析・採点・投稿案（3 時間ごと） |
| `workflows/C_approval.json` | Workflow C：承認管理・期限切れ・重複投稿防止（毎日 7:10） |
| `workflows/E_error_logger.json` | Workflow E：ワークフロー停止時のエラー記録 |
| `templates/setup-sheets.gs` | スプレッドシートを自動作成する Apps Script |
| `templates/savings_bot_template.xlsx`, `templates/*.csv` | スプレッドシートのテンプレート |
| `scripts/` | ロジック本体（`lib/`）、ビルド・検証・情報源確認スクリプト |
| `tests/` | 自動テスト |

## 開発

```bash
cd savings-bot
npm test                 # 自動テスト（外部接続なし）
npm run build            # prompts / workflows / templates を再生成
npm run validate         # ワークフロー JSON の構造検証
npm run check:sources    # 情報源の実取得確認（ネットワーク必要）
npm run build:xlsx       # xlsx テンプレート生成（Python + openpyxl）

# 本物の n8n CLI での統合テスト（任意。n8n 2.x は Node.js 24 以上が必要）
N8N_BIN=/path/to/node_modules/.bin/n8n node --test tests/n8n-real.test.js
```

`workflows/*.json` はビルド生成物です。ロジックは `scripts/lib` と `scripts/nodes` を編集してください。

## 注意

- 本システムが作るのは「投稿案」です。投稿内容の正確性・適法性の最終確認は人間が行ってください。
- メディアの RSS を収益化したアカウントで使う前に、各社の利用規約を確認してください（SOURCES.md）。
- アフィリエイト等で収益化する場合は、広告であることの明示（景品表示法のステルスマーケティング規制、X のルール）が必要です。
