/**
 * 節約情報ボット用スプレッドシートの初期設定（自動生成: scripts/build-templates.js）
 * 使い方: 空のスプレッドシート → 拡張機能 → Apps Script に貼り付け → setupSavingsBot を実行
 * 既存のシートがある場合は見出しの不足分だけを追加し、データは削除・上書きしません。
 */
const SHEETS = {
  "items": [
    "item_id",
    "status",
    "rank",
    "score",
    "genre",
    "title",
    "campaign_name",
    "provider",
    "net_savings_yen",
    "est_minutes",
    "yen_per_hour",
    "end_date",
    "start_date",
    "post_text",
    "post_length",
    "review_note",
    "reject_reason",
    "approved_by",
    "approved_at",
    "approved_text_hash",
    "posted_at",
    "posted_url",
    "audience",
    "key_conditions",
    "risks",
    "flags",
    "official_url",
    "official_status",
    "link",
    "source_id",
    "source_name",
    "source_trust",
    "published_at",
    "fetched_at",
    "analyzed_at",
    "reward_value_yen",
    "required_spend_yen",
    "score_breakdown",
    "scenarios_json",
    "evidence_json",
    "validation_issues",
    "summary",
    "description",
    "fetch_url",
    "dedup_key",
    "title_key",
    "campaign_key",
    "retry_count",
    "error_message",
    "model",
    "updated_at"
  ],
  "sources": [
    "source_id",
    "enabled",
    "name",
    "type",
    "url",
    "trust",
    "genre_default",
    "include_keywords",
    "exclude_keywords",
    "max_items",
    "max_age_days",
    "fetch_interval_hours",
    "tos_note",
    "last_fetched_at",
    "last_status",
    "last_item_count",
    "last_new_count",
    "consecutive_failures",
    "last_error"
  ],
  "settings": [
    "key",
    "value",
    "description"
  ],
  "errors": [
    "timestamp",
    "workflow",
    "stage",
    "source_id",
    "item_id",
    "message",
    "detail"
  ],
  "run_log": [
    "timestamp",
    "workflow",
    "summary",
    "fetched",
    "new_items",
    "duplicates",
    "filtered",
    "errors",
    "analyzed",
    "cost_jpy"
  ],
  "cost_log": [
    "timestamp",
    "month",
    "workflow",
    "item_id",
    "model",
    "prompt_tokens",
    "completion_tokens",
    "cost_usd",
    "cost_jpy"
  ]
};
const STATUSES = ["未評価","要確認","承認待ち","承認済み","却下","投稿済み","期限切れ","エラー"];
const SETTINGS_ROWS = [["ai_provider","gemini","AI の提供元（gemini / openai）。Apps Script 版で使用。n8n 版は常に OpenAI"],["gemini_model","gemini-flash-lite-latest","Gemini のモデル名（無料枠のあるモデルを指定）"],["gemini_price_input_per_1m_usd",0,"Gemini 入力単価(USD/100万トークン)。無料枠なら 0"],["gemini_price_output_per_1m_usd",0,"Gemini 出力単価(USD/100万トークン)。無料枠なら 0"],["ai_daily_max_items",150,"1日に AI 評価する最大件数（無料枠の回数制限対策）"],["ai_call_interval_ms",4500,"AI 呼び出しの間隔（ミリ秒）。無料枠の1分あたり回数制限対策"],["openai_model","gpt-5-mini","OpenAI のモデル名。単価を変えたら price_* も更新する"],["openai_max_completion_tokens",6000,"1件あたりの最大出力トークン（推論トークンを含む）"],["openai_reasoning_effort","low","gpt-5 系の推論量（minimal/low/medium/high）。空欄で送信しない"],["max_items_per_run",10,"Workflow B が1回で評価する最大件数"],["source_text_max_chars",12000,"AI に渡す本文の最大文字数（費用に直結）"],["monthly_budget_jpy",1000,"AI 費用の月次上限（円）。残予算を残り日数で割った額を1日の上限として配分する"],["usd_jpy",155,"費用換算用の為替レート"],["price_input_per_1m_usd",0.25,"入力100万トークンあたりの単価(USD)。OpenAI の最新価格に合わせて更新"],["price_output_per_1m_usd",2,"出力100万トークンあたりの単価(USD)。OpenAI の最新価格に合わせて更新"],["point_rate_major",1,"主要ポイント（通常ポイント）の円換算率"],["point_rate_minor",0.8,"その他ポイントの円換算率"],["point_rate_limited",0.7,"期間限定ポイントの円換算率"],["coupon_rate",0.8,"クーポン（次回利用が必要）の円換算率"],["free_item_rate",0.7,"無料でもらえる物品の円換算率（定価に対して）"],["other_reward_rate",0.5,"その他の特典の円換算率"],["major_point_programs","楽天|dポイント|Ponta|PayPay|Vポイント|WAON|nanaco|Amazon|JRE|マイル|Tポイント|au PAY","主要ポイントとみなす名称（| 区切り）"],["hourly_value_floor_jpy",1000,"参考値: 時間価値の下限（円/時）"],["rank_cap_unverified",74,"公式未確認の場合の点数上限"],["rank_cap_partial",89,"公式で一部のみ確認できた場合の点数上限"],["post_max_weighted",280,"X の重み付き文字数上限"],["post_hashtags","#節約 #お得情報","投稿末尾のハッシュタグ（空欄で付けない）"],["post_disclaimer","※条件は公式で要確認","投稿に入れる注意書き（空欄で付けない）"],["dup_post_window_days",30,"同一キャンペーンの再投稿を防ぐ日数"],["max_retries",3,"エラー時の再評価回数の上限"],["target_areas","全国|広島県|山口県岩国市|山口県和木町|山口県柳井市|山口県周防大島町|山口県上関町|山口県田布施町|山口県平生町|山口県光市|山口県下松市|山口県周南市","対象地域（| 区切り）。「全国」/ 都道府県名（県全体）/ 都道府県名+市町村名（その市町だけ）。空欄で絞り込まない"],["max_age_days",21,"情報源で指定がない場合の、取り込む記事の最大経過日数"],["backlog_days",7,"未評価のままこの日数を過ぎた行は自動で却下（優先度が低く AI 評価されなかったもの）"],["user_agent","SavingsInfoBot/0.1 (+n8n; respects robots.txt)","HTTP 取得時の User-Agent（robots.txt 判定にも使用）"]];
const SOURCES = [{"source_id":"prtimes_all","enabled":"TRUE","name":"PR TIMES 新着プレスリリース","type":"rss","url":"https://prtimes.jp/index.rdf","trust":"primary_company","genre_default":"other","include_keywords":"キャンペーン|還元|ポイント|プレゼント|無料|割引|半額|値下げ|クーポン|セール|キャッシュバック|特典|お得","exclude_keywords":"ウェビナー|セミナー|講座|法人向け|BtoB|導入事例|採用|資金調達|説明会|展示会|カンファレンス|求人|決算|業務提携|ホワイトペーパー|診断|参加費無料|入場無料|スクール|フェス|調査|レポート|のポイント」|ポイントを解説|ポイントとは|受講|体験会|イベント|展示|講演|想定年利|高利回り|利回り|元本保証|ファンド|暗号資産|学ぶ|資産運用|分散投資|投資","max_items":15,"max_age_days":7,"fetch_interval_hours":2,"tos_note":"企業の一次発表。robots.txt は全体許可。記事本文の転載はせず、要約とリンクのみ投稿する"},{"source_id":"ktai_watch","enabled":"TRUE","name":"ケータイ Watch","type":"rss","url":"https://k-tai.watch.impress.co.jp/data/rss/1.0/ktw/feed.rdf","trust":"media","genre_default":"telecom","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|プレゼント|キャッシュバック|お得|料金|セール|クーポン","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":10,"max_age_days":7,"fetch_interval_hours":4,"tos_note":"報道記事。発見用途のみ。公式ページで照合する。収益化時は利用規約を再確認"},{"source_id":"travel_watch","enabled":"TRUE","name":"トラベル Watch","type":"rss","url":"https://travel.watch.impress.co.jp/data/rss/1.0/trw/feed.rdf","trust":"media","genre_default":"travel","include_keywords":"キャンペーン|割引|セール|無料|ポイント|マイル|クーポン|お得|半額|還元|値下げ","exclude_keywords":"付録|想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":10,"max_age_days":7,"fetch_interval_hours":4,"tos_note":"報道記事。発見用途のみ。公式ページで照合する"},{"source_id":"impress_watch","enabled":"TRUE","name":"Impress Watch","type":"rss","url":"https://www.watch.impress.co.jp/data/rss/1.0/ipw/feed.rdf","trust":"media","genre_default":"other","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|プレゼント|キャッシュバック|お得|セール|クーポン|半額","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":10,"max_age_days":7,"fetch_interval_hours":4,"tos_note":"報道記事。発見用途のみ。robots.txt は /docs/kyodonews/ 等を Googlebot に制限（本システムは対象外）"},{"source_id":"itmedia_mobile","enabled":"TRUE","name":"ITmedia Mobile","type":"rss","url":"https://rss.itmedia.co.jp/rss/2.0/mobile.xml","trust":"media","genre_default":"telecom","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|プレゼント|キャッシュバック|お得|料金|セール","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":10,"max_age_days":7,"fetch_interval_hours":4,"tos_note":"報道記事。ITmedia 利用規約で記事の無断転載は禁止。本文は転載せず要約とリンクのみ"},{"source_id":"itmedia_business","enabled":"TRUE","name":"ITmedia ビジネスオンライン","type":"rss","url":"https://rss.itmedia.co.jp/rss/2.0/business.xml","trust":"media","genre_default":"other","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|セール|お得|半額","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":5,"max_age_days":7,"fetch_interval_hours":6,"tos_note":"報道記事。ITmedia 利用規約で記事の無断転載は禁止。本文は転載せず要約とリンクのみ"},{"source_id":"kakaku_mag","enabled":"TRUE","name":"価格.comマガジン","type":"rss","url":"https://kakakumag.com/rss/","trust":"media","genre_default":"other","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|セール|お得|半額|クーポン","exclude_keywords":"おすすめ|ランキング|レビュー|想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":5,"max_age_days":7,"fetch_interval_hours":6,"tos_note":"robots.txt で /article/pr/ は禁止（自動で取得を見送る）"},{"source_id":"jgrants","enabled":"TRUE","name":"jGrants 補助金（デジタル庁 公開API）","type":"jgrants","url":"https://api.jgrants-portal.go.jp/exp/v1/public/subsidies?keyword=%E8%A3%9C%E5%8A%A9%E9%87%91&sort=created_date&order=DESC&acceptance=1","trust":"official","genre_default":"subsidy","include_keywords":"","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":5,"max_age_days":60,"fetch_interval_hours":12,"tos_note":"公式API。大半は事業者向け。ポータル画面(www.jgrants-portal.go.jp)は robots.txt で禁止のため詳細はAPIで取得"},{"source_id":"caa_news","enabled":"FALSE","name":"消費者庁 新着情報","type":"rss","url":"https://www.caa.go.jp/news.rss","trust":"official","genre_default":"other","include_keywords":"注意|詐欺|被害|リコール","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":5,"max_age_days":7,"fetch_interval_hours":24,"tos_note":"取得可。節約情報は少ないため既定は無効（悪質なお得話への注意喚起の参考用）"}];
const VIEWS = {
  "review_queue": {
    "header": [
      "item_id",
      "status",
      "rank",
      "score",
      "campaign_name",
      "net_savings_yen",
      "est_minutes",
      "end_date",
      "post_text",
      "post_length",
      "review_note",
      "official_url",
      "approved_by"
    ],
    "formula": "=IFERROR(SORT(FILTER({items!A2:A,items!B2:B,items!C2:C,items!D2:D,items!G2:G,items!I2:I,items!J2:J,items!L2:L,items!N2:N,items!O2:O,items!P2:P,items!AA2:AA,items!R2:R}, (items!B2:B=\"承認待ち\")+(items!B2:B=\"要確認\")), 4, FALSE), \"承認待ち・要確認はありません\")"
  },
  "post_queue": {
    "header": [
      "item_id",
      "status",
      "rank",
      "score",
      "campaign_name",
      "net_savings_yen",
      "est_minutes",
      "end_date",
      "post_text",
      "post_length",
      "review_note",
      "official_url",
      "approved_by"
    ],
    "formula": "=IFERROR(FILTER({items!A2:A,items!B2:B,items!C2:C,items!D2:D,items!G2:G,items!I2:I,items!J2:J,items!L2:L,items!N2:N,items!O2:O,items!P2:P,items!AA2:AA,items!R2:R}, items!B2:B=\"承認済み\"), \"承認済み（投稿待ち）はありません\")"
  }
};

function setupSavingsBot() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEETS).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const header = SHEETS[name];
    const lastCol = Math.max(sh.getLastColumn(), 1);
    const current = sh.getRange(1, 1, 1, lastCol).getValues()[0].filter(String);
    if (current.length === 0) {
      sh.getRange(1, 1, 1, header.length).setValues([header]);
    } else {
      const missing = header.filter(function (h) { return current.indexOf(h) < 0; });
      if (missing.length) sh.getRange(1, current.length + 1, 1, missing.length).setValues([missing]);
    }
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, sh.getLastColumn()).setFontWeight('bold').setBackground('#e8f0fe');
  });
  // 初期データ（空のときだけ）
  const settings = ss.getSheetByName('settings');
  if (settings.getLastRow() < 2) settings.getRange(2, 1, SETTINGS_ROWS.length, 3).setValues(SETTINGS_ROWS);
  const sources = ss.getSheetByName('sources');
  if (sources.getLastRow() < 2) {
    const rows = SOURCES.map(function (s) { return SHEETS.sources.map(function (h) { return s[h] === undefined ? '' : s[h]; }); });
    sources.getRange(2, 1, rows.length, SHEETS.sources.length).setValues(rows);
  }
  // ステータスの入力規則
  const items = ss.getSheetByName('items');
  const statusCol = SHEETS.items.indexOf('status') + 1;
  const rule = SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).setAllowInvalid(false).build();
  items.getRange(2, statusCol, items.getMaxRows() - 1, 1).setDataValidation(rule);
  // 承認作業用ビュー
  Object.keys(VIEWS).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, VIEWS[name].header.length).setValues([VIEWS[name].header]).setFontWeight('bold');
    sh.getRange(2, 1).setFormula(VIEWS[name].formula);
    sh.setFrozenRows(1);
  });
  SpreadsheetApp.getUi().alert('セットアップ完了。スプレッドシート ID: ' + ss.getId());
}
