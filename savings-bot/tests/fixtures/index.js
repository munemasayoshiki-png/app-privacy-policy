'use strict';
// テスト用の合成データ（実在サイトの記事本文は著作権に配慮して含めない）
// 日付はテスト実行日を基準に生成する。

const { toJstIso, jstDate } = require('../../scripts/lib/util');

function daysFromNow(n, base) {
  const b = base || new Date();
  return new Date(b.getTime() + n * 86400000);
}
function ymd(n, base) { return jstDate(daysFromNow(n, base)); }
function rfc822(n, base) { return daysFromNow(n, base).toUTCString(); }

function rss2(base) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
<title>テストメディア</title><link>https://media.example.com/</link>
<item><title>Aペイ、コンビニで最大20％還元キャンペーン</title>
<link>https://media.example.com/news/1001.html?utm_source=rss&amp;utm_medium=feed</link>
<description><![CDATA[<p>Aペイは<b>コンビニ</b>での支払いで最大20%還元するキャンペーンを実施する。</p>]]></description>
<pubDate>${rfc822(0, base)}</pubDate><guid>https://media.example.com/news/1001.html</guid></item>
<item><title>新型スマートフォン「Xフォン」発表</title>
<link>https://media.example.com/news/1002.html</link>
<description>新製品の発表。</description><pubDate>${rfc822(0, base)}</pubDate></item>
<item><title>【速報】Aペイ、コンビニで最大20%還元キャンペーン！</title>
<link>https://media.example.com/news/1003.html</link>
<description>重複記事（タイトルが類似）。ポイント還元。</description><pubDate>${rfc822(0, base)}</pubDate></item>
<item><title>古いポイント還元キャンペーンのお知らせ</title>
<link>https://media.example.com/news/0001.html</link>
<description>ポイント還元。</description><pubDate>${rfc822(-90, base)}</pubDate></item>
<item><title>法人向け無料ウェビナーのご案内（ポイント還元セミナー）</title>
<link>https://media.example.com/news/1004.html</link>
<description>セミナー。</description><pubDate>${rfc822(0, base)}</pubDate></item>
</channel></rss>`;
}

function rdf(base) {
  return `<?xml version="1.0" encoding="UTF-8" ?>
<rdf:RDF xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<channel rdf:about="https://press.example.jp/index.rdf"><title>テストプレス</title></channel>
<item rdf:about="https://press.example.jp/r/2001.html"><title>Bモバイル、乗り換えで5,000ポイントプレゼント</title>
<link>https://press.example.jp/r/2001.html</link><description>Bモバイルは乗り換えで5,000ポイントを進呈。</description>
<dc:date>${toJstIso(daysFromNow(-1, base))}</dc:date></item>
<item rdf:about="https://press.example.jp/r/2002.html"><title>&lt;新商品&gt; 季節限定ドリンク &amp; スイーツ発売</title>
<link>https://press.example.jp/r/2002.html</link><description>新商品の発売。</description>
<dc:date>${toJstIso(daysFromNow(-1, base))}</dc:date></item>
</rdf:RDF>`;
}

function atom(base) {
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>テスト官公庁</title>
<entry><title>電気料金の負担軽減支援について</title><link rel="alternate" href="https://www.example.go.jp/press/3001.html"/>
<id>tag:example.go.jp,2026:3001</id><updated>${toJstIso(daysFromNow(-2, base))}</updated>
<summary>電気・ガス料金の補助を実施します。</summary></entry>
</feed>`;
}

function jgrants(base) {
  return JSON.stringify({
    metadata: { resultset: { count: 2 } },
    result: [
      { id: 'a0WTEST000001', name: 'S-1', title: '省エネ家電買替補助金', target_area_search: '広島県', subsidy_max_limit: 50000,
        acceptance_start_datetime: daysFromNow(-3, base).toISOString(), acceptance_end_datetime: daysFromNow(30, base).toISOString(), target_number_of_employees: '従業員数の制約なし' },
      { id: 'a0WTEST000003', name: 'S-3', title: '都内中小企業向け設備補助金', target_area_search: '東京都', subsidy_max_limit: 100000,
        acceptance_start_datetime: daysFromNow(-3, base).toISOString(), acceptance_end_datetime: daysFromNow(30, base).toISOString() },
      { id: 'a0WTEST000002', name: 'S-2', title: '終了済み補助金', target_area_search: '全国', subsidy_max_limit: 100000,
        acceptance_start_datetime: daysFromNow(-60, base).toISOString(), acceptance_end_datetime: daysFromNow(-1, base).toISOString() },
    ],
  });
}

// 記事ページ（メディア）。公式ページへのリンクを含む
function articleHtml(base) {
  const end = ymd(10, base);
  const [, m, d] = end.split('-').map(Number);
  return `<!doctype html><html><head><title>Aペイ、コンビニで最大20％還元</title><script>var x=1;</script></head>
<body><nav><a href="https://media.example.com/">トップ</a></nav>
<article><h1>Aペイ、コンビニで最大20％還元キャンペーン</h1>
<p>Aペイは、対象のコンビニでAペイ残高で支払うと、決済額の20%をAポイントで還元するキャンペーンを実施する。</p>
<p>期間は${m}月${d}日まで。付与上限は期間中1,000ポイント。事前のエントリーが必要。</p>
<p>付与されるポイントは期間限定ポイント。</p>
<p>詳細は<a href="https://www.apay.example.co.jp/campaign/conveni20">Aペイ公式キャンペーンページ</a>を参照。</p>
</article><footer><a href="https://media.example.com/about">会社概要</a></footer></body></html>`;
}

function officialHtml(base) {
  const end = ymd(10, base);
  const [, m, d] = end.split('-').map(Number);
  return `<!doctype html><html><head><title>コンビニ20%還元｜Aペイ</title></head><body>
<main><h1>コンビニで最大20%還元</h1><p>対象期間：〜${m}月${d}日 23:59</p>
<p>還元率：決済額の20%（期間限定Aポイント）</p><p>付与上限：期間中1,000ポイント</p>
<p>※要エントリー。</p></main></body></html>`;
}

// OpenAI 応答（正しい抽出）
function aiGood(base) {
  return {
    is_savings_offer: true, not_offer_reason: null,
    campaign_name: 'コンビニ最大20%還元キャンペーン', provider: 'Aペイ', genre: 'credit_cashless',
    summary: '対象コンビニでAペイ残高払いをすると20%をポイント還元（上限1,000ポイント）。',
    post_hook: 'コンビニ払いで20%還元',
    start_date: null, start_date_evidence: null,
    end_date: ymd(10, base), end_date_evidence: `期間は${Number(ymd(10, base).slice(5, 7))}月${Number(ymd(10, base).slice(8, 10))}日まで`,
    rewards: [{ kind: 'points', amount_yen: null, rate_percent: 20, cap_yen: 1000, point_program: 'Aポイント', points_limited_time: true, lottery_winners: null,
      evidence: '決済額の20%をAポイントで還元するキャンペーンを実施する / 付与上限は期間中1,000ポイント' }],
    required_spend_yen: null, required_spend_evidence: null, spend_type: 'everyday',
    recurring_cost_monthly_yen: null, recurring_months_min: null, recurring_evidence: null, auto_renewal: false,
    fees_yen: null, fees_evidence: null,
    steps: ['entry', 'payment_setting'], audience: 'nationwide_conditional', audience_note: 'Aペイ利用者',
    limited_quantity: false, key_conditions: ['事前エントリー必須', 'Aペイ残高払いのみ'], risks: ['期間限定ポイント'],
    official_url: 'https://www.apay.example.co.jp/campaign/conveni20', confidence: 'high', missing_info: [],
  };
}

// 根拠の引用を捏造した応答（本文にない「5,000円」を主張）
function aiFabricated(base) {
  const a = aiGood(base);
  a.rewards = [{ kind: 'cash', amount_yen: 5000, rate_percent: null, cap_yen: null, point_program: null, points_limited_time: null, lottery_winners: null,
    evidence: '全員に現金5,000円をプレゼント' }];
  a.official_url = 'https://fake-official.example.com/campaign';
  a.post_hook = '絶対もらえる5,000円';
  return a;
}

function chatResponse(content, usage) {
  return {
    id: 'chatcmpl-test', object: 'chat.completion', model: 'gpt-5-mini',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(content), refusal: null } }],
    usage: usage || { prompt_tokens: 3000, completion_tokens: 800, total_tokens: 3800 },
  };
}

function httpOk(body, status) { return { body, headers: { 'content-type': 'text/html' }, statusCode: status || 200, statusMessage: 'OK' }; }
function httpErr(message) { return { error: { message, name: 'NodeApiError' } }; }

const SOURCES = [
  { source_id: 'media_test', enabled: 'TRUE', name: 'テストメディア', type: 'rss', url: 'https://media.example.com/rss.xml', trust: 'media', genre_default: 'other',
    include_keywords: 'キャンペーン|還元|ポイント|無料|割引|補助', exclude_keywords: 'ウェビナー|セミナー|法人向け', max_items: 20, max_age_days: 21, fetch_interval_hours: 2 },
  { source_id: 'press_test', enabled: 'TRUE', name: 'テストプレス', type: 'rss', url: 'https://press.example.jp/index.rdf', trust: 'primary_company', genre_default: 'other',
    include_keywords: 'キャンペーン|還元|ポイント|プレゼント|無料', exclude_keywords: '', max_items: 20, max_age_days: 21, fetch_interval_hours: 2 },
  { source_id: 'jgrants_test', enabled: 'TRUE', name: 'jGrants', type: 'jgrants', url: 'https://api.jgrants-portal.go.jp/exp/v1/public/subsidies?keyword=補助', trust: 'official', genre_default: 'subsidy',
    include_keywords: '', exclude_keywords: '', max_items: 20, max_age_days: 60, fetch_interval_hours: 2 },
  { source_id: 'broken_test', enabled: 'TRUE', name: '壊れた情報源', type: 'rss', url: 'https://broken.example.com/rss', trust: 'media', genre_default: 'other',
    include_keywords: '', exclude_keywords: '', max_items: 20, max_age_days: 21, fetch_interval_hours: 2 },
  { source_id: 'disabled_test', enabled: 'FALSE', name: '無効', type: 'rss', url: 'https://disabled.example.com/rss', trust: 'media' },
];

module.exports = { daysFromNow, ymd, rss2, rdf, atom, jgrants, articleHtml, officialHtml, aiGood, aiFabricated, chatResponse, httpOk, httpErr, SOURCES };
