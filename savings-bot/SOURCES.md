# SOURCES.md — 情報源一覧と取得方法

情報源の定義は `config/sources.json`（初期値）→ スプレッドシートの `sources` シート（運用値）です。
運用中の追加・削除・無効化は `sources` シートを編集するだけで反映されます（ワークフローの再インポート不要）。

## 取得確認の結果（2026-11-23 実施）

`npm run check:sources`（`scripts/check-sources.js`）で、robots.txt・HTTP ステータス・解析件数・
キーワード通過件数を実際に確認した結果です。**取得できなかった情報源は有効にしていません。**

| source_id | 名称 | 種別 | 信頼区分 | 結果 | 取得件数 / キーワード通過 | 既定 |
|---|---|---|---|---|---|---|
| `prtimes_all` | PR TIMES 新着プレスリリース | RSS 1.0 | primary_company（企業の一次発表） | OK | 200 / 12 | 有効 |
| `ktai_watch` | ケータイ Watch | RSS 1.0 | media | OK | 30 / 11 | 有効 |
| `travel_watch` | トラベル Watch | RSS 1.0 | media | OK | 15 / 4 | 有効 |
| `impress_watch` | Impress Watch | RSS 1.0 | media | OK | 20 / 2 | 有効 |
| `itmedia_mobile` | ITmedia Mobile | RSS 2.0 | media | OK | 20 / 4 | 有効 |
| `itmedia_business` | ITmedia ビジネスオンライン | RSS 2.0 | media | OK | 20 / 0 | 有効 |
| `kakaku_mag` | 価格.comマガジン | RSS 2.0 | media | OK | 20 / 0 | 有効 |
| `jgrants` | jGrants 補助金（デジタル庁 公開API） | JSON API | official | OK | 193（受付中） | 有効（最大5件/回） |
| `caa_news` | 消費者庁 新着情報 | RSS 2.0 | official | OK | 20 / 2 | 無効（節約情報が少ない） |

### 確認したが採用しなかったもの

| 情報源 | 理由 |
|---|---|
| 経済産業省 `ml_index_release_atom.xml` | HTTP 404（URL 変更の可能性。正しい URL が分かれば追加可） |
| 国民生活センター `rss/news.xml` | HTTP 404 |
| 政府広報オンライン RSS | HTTP 403（アクセス拒否） |
| 資源エネルギー庁 RSS | HTTP 403 |
| 総務省 `news.rdf` | 取得は可能だが Shift_JIS。n8n の HTTP ノードは UTF-8 として扱うため文字化けする（Phase 2 で対応検討） |
| 金融庁 RSS | 取得可能だが採用・国際関係が中心で節約情報がほぼない |
| Google ニュース RSS | 利用条件が自動処理・商用利用に適さない可能性があり未採用 |
| 楽天市場 / Yahoo!ショッピング / Amazon の公式 API | アプリ登録・API キーが必要。Phase 2 の候補（未実装） |
| PayPay・d払い・各カード会社のキャンペーン一覧 | RSS/API がなく、ページの自動巡回は規約・robots.txt の確認が必要なため未実装 |

## 信頼区分（`trust`）

| 区分 | 意味 | 公式確認の扱い |
|---|---|---|
| `official` | 官公庁・自治体・公的 API | 取得本文での根拠検証が通れば「公式確認済み」 |
| `primary_company` | 企業自身の発表（PR TIMES 等） | 同上（本文を取得できずフィード要約のみの場合は「一部確認」） |
| `media` | 報道・メディア記事 | **発見用途のみ**。記事内リンクから公式ページを特定し、公式ページで数値・終了日を照合する。照合できなければ「要確認」かつ 74 点上限 |

## 取得の仕組み

1. **Workflow A** が `sources` シートを読み、`enabled=TRUE` かつ `fetch_interval_hours` を過ぎた情報源だけを取得。
2. HTTP は `User-Agent: SavingsInfoBot/0.1 (+n8n; respects robots.txt)`、1 件ごとに 1.5 秒の間隔、タイムアウト 30 秒。
3. RSS 2.0 / RSS 1.0 (RDF) / Atom / jGrants JSON を解析し、`include_keywords` / `exclude_keywords` で一次選別。
4. `max_age_days` より古い記事、受付終了済み（jGrants）、リンクのない記事を除外。
5. URL 正規化キー・タイトル正規化キー・タイトル類似度（bigram Jaccard ≥ 0.8）で重複排除。
6. **Workflow B** が記事ページを取得する前に、そのサイトの robots.txt を取得して判定（禁止なら取得しない）。
   - robots.txt が 4xx → 制限なしとして取得、5xx・取得失敗 → 安全側で取得しない。
   - jGrants のポータル画面（www.jgrants-portal.go.jp）は robots.txt で全面禁止のため、詳細は公開 API から取得。
   - 価格.comマガジンの `/article/pr/` は robots.txt で禁止 → 自動で取得を見送ります。

## 利用規約・著作権への配慮

- 記事本文はシートに保存しません（AI 評価のためにメモリ上で使うだけ）。保存するのは要約・抽出した条件・
  根拠の短い引用（最大 200 文字）・URL です。
- 投稿文は本システムが作る独自の要約＋公式 URL で、記事の転載はしません（ITmedia の利用規約は無断転載を禁止）。
- メディアの RSS を **収益化したアカウントで利用する前に、各社の利用規約・RSS 利用条件を確認** してください
  （本システムはリンクと独自要約のみを扱う設計ですが、商用利用の可否は各社の判断です）。
- CAPTCHA 回避・ログインが必要なページ・大量巡回は行いません。

## 情報源の追加方法

1. `npm run check:sources` と同じ方法で取得可否を確認する（`config/sources.json` に追記して実行）。
2. `sources` シートに 1 行追加する。

| 列 | 例 | 説明 |
|---|---|---|
| `source_id` | `my_feed` | 一意な ID（英数字） |
| `enabled` | `TRUE` | `FALSE` で停止 |
| `name` | `○○ニュース` | 表示名 |
| `type` | `rss` | `rss`（RSS/Atom 自動判別）または `jgrants` |
| `url` | `https://.../feed.xml` | フィード URL |
| `trust` | `media` | `official` / `primary_company` / `media` |
| `genre_default` | `telecom` | キーワードで判定できないときのジャンル |
| `include_keywords` | `キャンペーン\|還元` | `\|` 区切り。空欄なら全件 |
| `exclude_keywords` | `セミナー\|採用` | `\|` 区切り |
| `max_items` | `10` | 1 回あたりの取り込み上限 |
| `max_age_days` | `7` | これより古い記事は取り込まない |
| `fetch_interval_hours` | `4` | 取得間隔（Workflow A の実行間隔より短くしても意味はない） |
| `tos_note` | | 規約確認のメモ |

`last_*` 列と `consecutive_failures` は Workflow A が自動更新します。
