'use strict';
// ライブラリ単体テスト
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../scripts/lib');
const F = require('./fixtures');

// ---------- 日付（日本時間） ----------
test('日付: 日本時間への変換と解釈', () => {
  const d = new Date('2026-11-22T15:30:00Z'); // JST 11/23 00:30
  assert.equal(L.jstDate(d), '2026-11-23');
  assert.equal(L.toJstIso(d), '2026-11-23T00:30:00+09:00');
  assert.equal(L.toJstIso(L.parseDate('2026年11月30日')), '2026-11-30T00:00:00+09:00');
  assert.equal(L.toJstIso(L.parseDate('2026/1/5 9:00')), '2026-01-05T09:00:00+09:00');
  assert.equal(L.toJstIso(L.parseDate('2026-12-31T00:00:00.000Z')), '2026-12-31T09:00:00+09:00');
  assert.equal(L.toJstIso(L.parseDate('Sun, 22 Nov 2026 15:30:00 GMT')), '2026-11-23T00:30:00+09:00');
  assert.equal(L.parseDate('不明'), null);
  assert.equal(L.isValidYmd('2026-02-30'), false);
  assert.equal(L.daysBetweenYmd('2026-11-23', '2026-12-01'), 8);
});

// ---------- フィード解析 ----------
test('フィード: RSS2 / RSS1.0 / Atom / jGrants を解析できる', () => {
  const r2 = L.parseFeed(F.rss2());
  assert.equal(r2.format, 'rss2');
  assert.equal(r2.items.length, 5);
  assert.match(r2.items[0].description, /コンビニ/);
  assert.doesNotMatch(r2.items[0].description, /<b>/);
  assert.match(r2.items[0].link, /^https:\/\/media\.example\.com\/news\/1001\.html/);
  assert.match(r2.items[0].published_at, /\+09:00$/);

  const r1 = L.parseFeed(F.rdf());
  assert.equal(r1.format, 'rss1');
  assert.equal(r1.items[1].title, '<新商品> 季節限定ドリンク & スイーツ発売');

  const at = L.parseFeed(F.atom());
  assert.equal(at.format, 'atom');
  assert.equal(at.items[0].link, 'https://www.example.go.jp/press/3001.html');

  const jg = L.parseJgrants(F.jgrants());
  assert.equal(jg.items.length, 3);
  assert.equal(jg.items[0].area_text, '広島県');
  assert.match(jg.items[0].link, /jgrants-portal\.go\.jp\/subsidy\//);
  assert.match(jg.items[0].fetch_url, /api\.jgrants-portal\.go\.jp/);
  assert.ok(jg.items[0].end_date);
});

test('フィード: HTML や壊れた入力はエラーとして返す（例外にしない）', () => {
  assert.match(L.parseFeed('<html><body>Not found</body></html>').error, /HTML/);
  assert.match(L.parseFeed('').error, /空/);
  assert.match(L.parseJgrants('{broken').error, /不正/);
  assert.equal(L.parseFeed(null).items.length, 0);
});

// ---------- 重複排除 ----------
test('重複: トラッキングパラメータ違いの URL は同一とみなす', () => {
  assert.equal(L.canonicalizeUrl('https://www.Example.com/a/?utm_source=x&b=2&a=1#top'), 'example.com/a?a=1&b=2');
  const a = L.dedupKeyFor({ link: 'https://example.com/a?utm_source=rss' });
  const b = L.dedupKeyFor({ link: 'https://www.example.com/a/' });
  assert.equal(a, b);
});

test('重複: 類似タイトルと既存行を除外する', () => {
  const items = L.parseFeed(F.rss2()).items;
  const { kept, duplicates } = L.dedupItems(items, [], {});
  assert.ok(duplicates.some((d) => /同一タイトル|類似タイトル/.test(d.reason)), '【速報】付きの記事を除外');
  assert.ok(L.dedupItems([{ title: 'Aペイ、コンビニで最大20%還元キャンペーンを開始', link: 'https://x.example.com/1' }], kept, {}).duplicates[0].reason.startsWith('類似タイトル'));
  const again = L.dedupItems(items, kept, {});
  assert.equal(again.kept.length, 0, '既存行と同じものは全件除外');
  assert.ok(L.titleSimilarity('Aペイ、コンビニで最大20％還元キャンペーン', '【速報】Aペイ、コンビニで最大20%還元キャンペーン！') >= 0.8);
  assert.ok(L.titleSimilarity('Aペイ、コンビニで最大20％還元', 'Bモバイル乗り換えで5000ポイント') < 0.3);
});

// ---------- キーワード・ジャンル ----------
test('キーワードフィルタとジャンル推定', () => {
  assert.equal(L.keywordFilter('最大20%還元キャンペーン', 'キャンペーン|還元', 'セミナー').pass, true);
  assert.equal(L.keywordFilter('ポイント還元セミナー', 'キャンペーン|還元', 'セミナー').pass, false);
  assert.equal(L.keywordFilter('新製品発表', 'キャンペーン', '').pass, false);
  assert.equal(L.guessGenre('PayPayで最大20%戻ってくる'), 'credit_cashless');
  assert.equal(L.guessGenre('省エネ家電の補助金'), 'subsidy');
  assert.equal(L.guessGenre('ドコモの新料金プラン'), 'telecom');
  assert.equal(L.guessGenre('pause the aurora', 'other'), 'other', '英単語の部分一致で誤判定しない');
});

// ---------- robots.txt ----------
test('robots.txt: 最長一致・ワイルドカード・UA グループ', () => {
  const g = L.parseRobots('User-agent: *\nDisallow: /private/\nAllow: /private/public\nDisallow: /*.pdf$\n\nUser-agent: SavingsInfoBot\nDisallow: /nobot/\n');
  assert.equal(L.isAllowed(g, '/private/x', 'Mozilla'), false);
  assert.equal(L.isAllowed(g, '/private/public/page', 'Mozilla'), true);
  assert.equal(L.isAllowed(g, '/doc/a.pdf', 'Mozilla'), false);
  assert.equal(L.isAllowed(g, '/doc/a.pdf?x=1', 'Mozilla'), true);
  assert.equal(L.isAllowed(g, '/nobot/x', 'SavingsInfoBot/0.1'), false);
  assert.equal(L.isAllowed(g, '/private/x', 'SavingsInfoBot/0.1'), true, '専用グループがあれば * は使わない');
  const jg = L.parseRobots('User-agent: *\nDisallow: /\nAllow: /index.html\n');
  assert.equal(L.isAllowed(jg, '/subsidy/abc', 'x'), false);
  assert.equal(L.decideFromResponse(404, '', '/a', 'x').allowed, true);
  assert.equal(L.decideFromResponse(503, '', '/a', 'x').allowed, false);
  assert.equal(L.decideFromResponse(0, '', '/a', 'x').allowed, false);
  assert.equal(L.isAllowed(L.parseRobots('User-agent: *\nDisallow:\n'), '/a', 'x'), true);
});

// ---------- 金額計算・採点 ----------
const S = Object.assign({}, L.DEFAULT_SETTINGS, { ai_provider: 'openai', ai_daily_max_items: 0 }); // 費用計算テストは OpenAI 単価で行う
const baseData = (over) => Object.assign({
  is_savings_offer: true, campaign_name: 'テスト', provider: 'X', rewards: [], spend_type: 'none', steps: ['entry'],
  audience: 'all_consumers', key_conditions: [], confidence: 'high', limited_quantity: false, auto_renewal: false,
  required_spend_yen: null, recurring_cost_monthly_yen: null, recurring_months_min: null, fees_yen: null, end_date: null,
}, over);
const ctx = (over) => Object.assign({ settings: S, today: '2026-11-23', publishedDate: '2026-11-23', officialStatus: 'verified' }, over);

test('計算: 現金・ポイント換算・還元率×支出（上限あり）', () => {
  assert.equal(L.valueReward({ kind: 'cash', amount_yen: 1000 }, null, S).value_yen, 1000);
  assert.equal(L.valueReward({ kind: 'points', amount_yen: 1000, point_program: '楽天ポイント' }, null, S).value_yen, 1000);
  assert.equal(L.valueReward({ kind: 'points', amount_yen: 1000, point_program: '謎ポイント' }, null, S).value_yen, 800);
  assert.equal(L.valueReward({ kind: 'points', amount_yen: 1000, points_limited_time: true }, null, S).value_yen, 700);
  assert.equal(L.valueReward({ kind: 'cashback', rate_percent: 10, cap_yen: 500 }, 3000, S).value_yen, 300);
  assert.equal(L.valueReward({ kind: 'cashback', rate_percent: 10, cap_yen: 500 }, 10000, S).value_yen, 500);
  const implied = L.valueReward({ kind: 'cashback', rate_percent: 20, cap_yen: 1000 }, null, S);
  assert.equal(implied.value_yen, 1000);
  assert.equal(implied.implied_spend_yen, 5000);
  assert.equal(L.valueReward({ kind: 'lottery', amount_yen: 100000 }, null, S).value_yen, 0, '抽選は期待値0円');
  assert.equal(L.valueReward({ kind: 'coupon', amount_yen: 500 }, null, S).value_yen, 400);
});

test('計算: 継続課金・手数料を差し引き、不要な購入シナリオを分ける', () => {
  const d = baseData({
    rewards: [{ kind: 'cash', amount_yen: 3000 }], recurring_cost_monthly_yen: 600, recurring_months_min: 2, fees_yen: 100,
    spend_type: 'discretionary', required_spend_yen: 10000, auto_renewal: true, steps: ['account_signup', 'payment_setting'],
  });
  const ev = L.evaluate(d, ctx());
  assert.equal(ev.net_savings_yen, 3000 - 1200 - 100);
  const buy = ev.scenarios.find((s) => /新たに購入/.test(s.name));
  assert.equal(buy.net_savings_yen, 1700 - 10000, '購入のための支出は節約にならない');
  const forget = ev.scenarios.find((s) => /解約を忘れた/.test(s.name));
  assert.equal(forget.net_savings_yen, 1700 - 600);
  assert.ok(ev.flags.includes('自動更新・継続課金あり'));
  assert.equal(ev.est_minutes, 3 + 10 + 10);
  assert.equal(ev.yen_per_hour, Math.round(1700 / (23 / 60)));
});

test('採点: 配点の上限・ランク境界・公式未確認の上限', () => {
  assert.equal(L.rankOf(90), 'S'); assert.equal(L.rankOf(89), 'A'); assert.equal(L.rankOf(75), 'A');
  assert.equal(L.rankOf(74), 'B'); assert.equal(L.rankOf(60), 'B'); assert.equal(L.rankOf(59), 'C'); assert.equal(L.rankOf(null), '要確認');
  const big = baseData({ rewards: [{ kind: 'cash', amount_yen: 50000 }], steps: [] });
  const v = L.evaluate(big, ctx());
  assert.equal(v.breakdown.savings, 30);
  assert.equal(v.breakdown.time, 25);
  assert.equal(v.breakdown.availability, 20);
  assert.equal(v.breakdown.safety, 15);
  assert.equal(v.breakdown.freshness, 10);
  assert.equal(v.score, 100); assert.equal(v.rank, 'S');
  const u = L.evaluate(big, ctx({ officialStatus: 'unverified' }));
  assert.ok(u.score <= 74, '公式未確認は高評価にしない');
  const p = L.evaluate(big, ctx({ officialStatus: 'partial' }));
  assert.ok(p.score <= 89);
  const none = L.evaluate(baseData({ rewards: [{ kind: 'other', amount_yen: null }] }), ctx());
  assert.equal(none.evaluable, false); assert.equal(none.rank, '要確認');
  for (const n of [0, 50, 999, 5000, 1e6]) {
    const e = L.evaluate(baseData({ rewards: [{ kind: 'cash', amount_yen: n }] }), ctx());
    assert.ok(e.score >= 0 && e.score <= 100);
  }
});

test('採点: 鮮度は公開日からの日数で減点', () => {
  const d = baseData({ rewards: [{ kind: 'cash', amount_yen: 1000 }] });
  assert.equal(L.evaluate(d, ctx({ publishedDate: '2026-11-23' })).breakdown.freshness, 10);
  assert.equal(L.evaluate(d, ctx({ publishedDate: '2026-11-18' })).breakdown.freshness, 6);
  assert.equal(L.evaluate(d, ctx({ publishedDate: '2026-09-01' })).breakdown.freshness, 0);
});

// ---------- AI 出力の検証（捏造防止） ----------
const SRC = 'タイトル: テスト\n本文:\nAペイは決済額の20%をAポイントで還元する。付与上限は期間中1,000ポイント。期間は12月3日まで。詳細は公式へ。';

test('検証: 本文にない引用・数値・URL を破棄する', () => {
  const ai = {
    is_savings_offer: true, campaign_name: 'テスト', genre: 'points', confidence: 'high', steps: ['entry', 'hack'],
    rewards: [
      { kind: 'points', rate_percent: 20, cap_yen: 1000, evidence: '決済額の20%をAポイントで還元する' },
      { kind: 'cash', amount_yen: 5000, evidence: '全員に5,000円' },
      { kind: 'points', amount_yen: 3000, evidence: '付与上限は期間中1,000ポイント' },
    ],
    end_date: '2026-12-03', end_date_evidence: '期間は12月3日まで',
    official_url: 'https://made-up.example.com/',
  };
  const v = L.validateExtraction(ai, { sourceText: SRC, allowedUrls: ['https://ok.example.com/'], articleUrl: 'https://media.example.com/1' });
  assert.equal(v.data.rewards.length, 2, '本文にない引用の特典は除外');
  assert.equal(v.data.rewards[0].cap_yen, null, '引用に含まれない上限値は破棄');
  assert.equal(v.data.rewards[1].amount_yen, null, '引用に含まれない数値は破棄');
  assert.equal(v.data.official_url, null, '推測URLは破棄');
  assert.deepEqual(v.data.steps, ['entry']);
  assert.equal(v.data.end_date, '2026-12-03');
  assert.ok(v.issues.some((i) => /根拠の引用が本文に見つからない/.test(i)));
});

test('検証: 根拠の年が違う日付・不正な日付を破棄する', () => {
  const v = L.validateExtraction({ is_savings_offer: true, campaign_name: 'x', rewards: [{ kind: 'cash', amount_yen: 1000, evidence: '1,000円を還元する特典' }],
    end_date: '2027-12-03', end_date_evidence: '2026年12月3日まで' }, { sourceText: '1,000円を還元する特典。2026年12月3日まで' });
  assert.equal(v.data.end_date, null);
  const v2 = L.validateExtraction({ is_savings_offer: true, campaign_name: 'x', rewards: [], end_date: '2026-13-01' }, { sourceText: 'x' });
  assert.equal(v2.data.end_date, null);
  assert.equal(v2.critical, true);
  assert.equal(L.validateExtraction(null, { sourceText: '' }).critical, true);
  assert.equal(L.validateExtraction('文字列', { sourceText: '' }).critical, true);
  assert.equal(L.validateExtraction([], { sourceText: '' }).critical, true);
});

test('検証: 漢数字の単位（万・千）とカンマを解釈する', () => {
  assert.ok(L.numbersIn('最大15万マイル').has(150000));
  assert.ok(L.numbersIn('１万５０００円').has(15000));
  assert.ok(L.numbersIn('5,000ポイント').has(5000));
  assert.ok(L.numbersIn('0.5%還元').has(0.5));
});

test('公式ページ照合: 一致・一部一致・不一致', () => {
  const d = { rewards: [{ rate_percent: 20, cap_yen: 1000 }], end_date: '2026-12-03' };
  assert.equal(L.verifyAgainstOfficial(d, '還元率20%、上限1,000ポイント、12月3日まで。'.repeat(3)).status, 'verified');
  assert.equal(L.verifyAgainstOfficial(d, '還元率20%、上限500ポイント、11月30日まで。'.repeat(3)).status, 'partial');
  assert.equal(L.verifyAgainstOfficial(d, '全く関係のないページです。'.repeat(10)).status, 'unverified');
  assert.equal(L.verifyAgainstOfficial(d, '').status, 'unverified');
});

// ---------- X 文字数 ----------
test('X文字数: 日本語は2、英数は1、URLは23', () => {
  assert.equal(L.weightedLength('abc'), 3);
  assert.equal(L.weightedLength('あいう'), 6);
  assert.equal(L.weightedLength('https://example.com/very/long/path?with=query&and=more'), 23);
  assert.equal(L.weightedLength('詳細 https://a.co'), 2 * 2 + 1 + 23);
  assert.equal(L.weightedLength('あ'.repeat(140)), 280);
  assert.equal(L.isWithinLimit('あ'.repeat(141)), false);
  assert.equal(L.weightedLength('“引用”'), 1 + 4 + 1, '一般句読点は1');
});

test('投稿文: 長い条件でも280以内に収め、必須要素を残す', () => {
  const d = baseData({
    campaign_name: 'とても長いキャンペーン名'.repeat(4), provider: 'テスト提供者', post_hook: '一言要約です',
    key_conditions: ['条件その一はとても長い説明文になっています', '条件その二もとても長い説明文になっています', '条件その三もとても長い説明文です'],
    end_date: '2026-12-31', audience: 'all_consumers', rewards: [{ kind: 'cash', amount_yen: 1500 }],
  });
  const ev = L.evaluate(d, ctx());
  const url = 'https://www.example.co.jp/campaign/very/long/url/that/should/count/as/23?x=1';
  const p = L.buildPost({ data: d, evaluation: ev, url, settings: S });
  assert.ok(p.within_limit, `長さ ${p.length}`);
  assert.ok(p.text.includes(url));
  assert.match(p.text, /お得度[SABC]/);
  assert.match(p.text, /実質節約：約1,500円/);
  assert.match(p.text, /12\/31まで/);
  assert.match(p.text, /手間：約\d+分/);
});

test('投稿文: 誇張表現・根拠のない数値を含む一言要約は採用しない', () => {
  assert.equal(L.validateHook('絶対お得なキャンペーン', []).ok, false);
  assert.equal(L.validateHook('最大5000円もらえる', [1000]).ok, false);
  assert.equal(L.validateHook('最大1,000円戻る', [1000]).ok, true);
  const d = baseData({ post_hook: '今すぐ急げ', rewards: [{ kind: 'cash', amount_yen: 1000 }] });
  const ev = L.evaluate(d, ctx());
  const p = L.buildPost({ data: d, evaluation: ev, url: 'https://x.example.com', settings: S });
  assert.doesNotMatch(p.text, /今すぐ/);
  assert.ok(p.hook_issue);
  assert.equal(L.containsBanned(p.text), null);
});

// ---------- 費用 ----------
test('費用: トークン数から費用を見積もり、月次予算で件数を制限', () => {
  const c = L.estimateCost({ prompt_tokens: 1e6, completion_tokens: 1e6 }, S);
  assert.equal(c.cost_usd, 2.25);
  assert.equal(c.cost_jpy, 2.25 * S.usd_jpy);
  const rows = [{ month: '2026-11', cost_jpy: '400' }, { month: '2026-11', cost_jpy: 100 }, { month: '2026-10', cost_jpy: 9999 }];
  assert.equal(L.monthSpentJpy(rows, '2026-11'), 500);
  assert.equal(L.budgetAllowance(rows, '2026-11', S).max_items, S.max_items_per_run);
  assert.equal(L.budgetAllowance([{ month: '2026-11', cost_jpy: 1000 }], '2026-11', S).max_items, 0, '予算到達で0件');
});

test('設定: シートの値を型変換し、不正値は既定値', () => {
  const { settings, warnings } = L.loadSettings([{ key: 'monthly_budget_jpy', value: '2,000' }, { key: 'usd_jpy', value: 'abc' }, { key: 'openai_model', value: 'gpt-4.1-mini' }, {}]);
  assert.equal(settings.monthly_budget_jpy, 2000);
  assert.equal(settings.usd_jpy, L.DEFAULT_SETTINGS.usd_jpy);
  assert.equal(settings.openai_model, 'gpt-4.1-mini');
  assert.equal(warnings.length, 1);
});

test('OpenAI: リクエスト生成とエラー応答の解析', () => {
  const req = L.buildExtractionRequest({ item: { title: 't', link: 'https://a.example.com', source_name: 's', source_trust: 'media', genre: 'other' }, sourceText: '本文 {{title}}', links: [], settings: S, today: '2026-11-23' });
  assert.equal(req.response_format.type, 'json_schema');
  assert.equal(req.response_format.json_schema.strict, true);
  assert.equal(req.reasoning_effort, 'low');
  assert.equal(req.temperature, undefined);
  assert.match(req.messages[1].content, /本文 \{\{title\}\}/, '本文中の {{}} は置換しない');
  const r41 = L.buildExtractionRequest({ item: { title: 't' }, sourceText: 'x', settings: Object.assign({}, S, { openai_model: 'gpt-4.1-mini' }), today: '' });
  assert.equal(r41.temperature, 0);
  assert.equal(L.parseChatResponse({ error: { message: 'Rate limit' } }).ok, false);
  assert.equal(L.parseChatResponse({ choices: [{ finish_reason: 'length', message: { content: '{' } }] }).ok, false);
  assert.equal(L.parseChatResponse({ choices: [{ message: { content: 'not json' } }] }).ok, false);
  assert.equal(L.parseChatResponse({ choices: [{ message: { refusal: 'no' } }] }).ok, false);
  assert.equal(L.parseChatResponse(F.chatResponse({ a: 1 })).ok, true);
});

test('スキーマ: Structured Outputs の strict 要件（全プロパティ required・additionalProperties=false）', () => {
  const schema = require('../prompts/extraction_schema.json').schema;
  const check = (s, p) => {
    if (s.type === 'object') {
      assert.equal(s.additionalProperties, false, p);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), p);
      for (const [k, v] of Object.entries(s.properties)) check(v, `${p}.${k}`);
    }
    if (s.type === 'array') check(s.items, `${p}[]`);
  };
  check(schema, '$');
});

test('シート: 列外のキーを捨て、配列は JSON 文字列にする', () => {
  const r = L.toRow('items', { item_id: 'x', flags: ['a'], unknown: 1 });
  assert.equal(r.unknown, undefined);
  assert.equal(r.flags, '["a"]');
  assert.equal(r.status, '');
  const p = L.toRow('items', { item_id: 'x', status: '承認待ち' }, { partial: true });
  assert.deepEqual(Object.keys(p), ['item_id', 'status']);
  assert.throws(() => L.toRow('nope', {}));
});

test('検証: 複数箇所の引用は " / " 区切りで、すべてが本文に必要', () => {
  const src = L.normalizeForMatch('決済額の20%を還元する。付与上限は1,000ポイント。');
  assert.equal(L.quoteInSource('決済額の20%を還元する / 付与上限は1,000ポイント', src), true);
  assert.equal(L.quoteInSource('決済額の20%を還元する / 上限は5,000ポイント', src), false);
  assert.ok(L.numberInQuote(1000, '決済額の20%を還元する / 付与上限は1,000ポイント'));
});

test('URL: グローバル URL を使わずに解析・相対解決・正規化できる', () => {
  assert.equal(L.isHttpUrl('https://example.co.jp/a?b=1#c'), true);
  assert.equal(L.isHttpUrl('ftp://example.com'), false);
  assert.equal(L.isHttpUrl('javascript:alert(1)'), false);
  assert.equal(L.isHttpUrl('https://'), false);
  assert.equal(L.originOf('HTTPS://Example.COM:443/x'), 'https://example.com');
  assert.equal(L.originOf('http://127.0.0.1:8080/x'), 'http://127.0.0.1:8080');
  assert.equal(L.pathWithQuery('https://a.example.com'), '/');
  assert.equal(L.pathWithQuery('https://a.example.com/p/q?x=1#h'), '/p/q?x=1');
  assert.equal(L.resolveUrl('/c/d', 'https://a.example.com/x/y.html'), 'https://a.example.com/c/d');
  assert.equal(L.resolveUrl('z.html', 'https://a.example.com/x/y.html'), 'https://a.example.com/x/z.html');
  assert.equal(L.resolveUrl('../z.html?q=1', 'https://a.example.com/x/y/w.html'), 'https://a.example.com/x/z.html?q=1');
  assert.equal(L.resolveUrl('//cdn.example.com/a', 'https://a.example.com/'), 'https://cdn.example.com/a');
  assert.equal(L.resolveUrl('mailto:x@example.com', 'https://a.example.com/'), '');
  assert.equal(L.registrableDomain('https://www.apay.example.co.jp/c'), 'example.co.jp');
  assert.equal(L.sameSite('https://news.example.com/a', 'https://www.example.com/b'), true);
  assert.equal(L.sameSite('http://127.0.0.1/a', 'http://localhost/b'), false);
  const links = L.extractLinks('<a href="/a">A</a><a href="mailto:x@y">m</a><a href="https://o.example.com/">O</a>', 'https://m.example.com/news/1.html');
  assert.deepEqual(links.map((l) => l.url), ['https://m.example.com/a', 'https://o.example.com/']);
});

test('予算: 月の残予算を残り日数で配分し、今日使った分を差し引く', () => {
  const s = Object.assign({}, S, { monthly_budget_jpy: 300, max_items_per_run: 100 });
  const per = L.worstCaseItemCostJpy(s);
  // 11/1（30日残り）: 1日あたり 10円
  const d1 = L.budgetAllowance([], '2026-11', s, '2026-11-01');
  assert.equal(d1.max_items, Math.floor(10 / per));
  // 11/30（最終日）: 残り全額を使える
  assert.equal(L.budgetAllowance([], '2026-11', s, '2026-11-30').max_items, Math.min(100, Math.floor(300 / per)));
  // 今日すでに 1日分を使った → 0件
  const used = [{ month: '2026-11', timestamp: '2026-11-01T09:00:00+09:00', cost_jpy: 10 }];
  assert.equal(L.budgetAllowance(used, '2026-11', s, '2026-11-01').max_items, 0);
  // 実績が5件以上あれば実績平均の1.5倍で見積もる
  const hist = Array.from({ length: 5 }, () => ({ month: '2026-10', cost_jpy: 0.4 }));
  assert.equal(L.expectedItemCostJpy(hist, s), 0.4 * 1.5);
  assert.equal(L.daysInMonth('2026-02'), 28);
});

test('優先度: 節約らしい見出しを先に評価し、セミナー等は後回し', () => {
  const good = { title: 'ドコモ、dポイント20%還元キャンペーン', description: '', genre: 'telecom', source_trust: 'media' };
  const seminar = { title: '資産運用を1日で学ぶ無料セミナーを開催', description: '', genre: 'other', source_trust: 'primary_company' };
  const product = { title: '新製品のタブレットを発売', description: '', genre: 'other', source_trust: 'primary_company' };
  assert.ok(L.priorityScore(good) > L.priorityScore(product));
  assert.ok(L.priorityScore(product) > L.priorityScore(seminar) || L.priorityScore(seminar) < L.priorityScore(good));
});

// ---------- Gemini ----------
test('Gemini: スキーマ変換（nullable・additionalProperties 除去）', () => {
  const g = L.toGeminiSchema(require('../prompts/extraction_schema.json').schema);
  assert.equal(g.type, 'OBJECT');
  assert.equal(g.properties.campaign_name.type, 'STRING');
  assert.equal(g.properties.campaign_name.nullable, true);
  assert.equal(g.properties.rewards.items.properties.amount_yen.type, 'NUMBER');
  assert.equal(g.properties.genre.enum.length, 12);
  assert.ok(!JSON.stringify(g).includes('additionalProperties'));
  assert.ok(!JSON.stringify(g).includes('"null"'));
  assert.deepEqual(g.required, require('../prompts/extraction_schema.json').schema.required);
});

test('Gemini: リクエスト変換と応答の解析', () => {
  const req = L.buildExtractionRequest({ item: { title: 't', link: 'https://a.example.com' }, sourceText: '本文', settings: S, today: '2026-11-30' });
  const g = L.toGeminiRequest(req, S);
  assert.match(g.systemInstruction.parts[0].text, /取得本文/);
  assert.equal(g.contents[0].role, 'user');
  assert.equal(g.generationConfig.responseMimeType, 'application/json');
  assert.equal(g.generationConfig.temperature, 0);
  assert.match(L.geminiEndpoint('gemini-2.5-flash-lite'), /models\/gemini-2\.5-flash-lite:generateContent$/);
  const ok = L.geminiToChatResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"is_savings_offer":false}' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 5 } });
  const parsed = L.parseChatResponse(ok);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.is_savings_offer, false);
  assert.equal(parsed.usage.completion_tokens, 25);
  assert.equal(L.parseChatResponse(L.geminiToChatResponse({ error: { code: 429, message: 'Resource exhausted', status: 'RESOURCE_EXHAUSTED' } })).ok, false);
  assert.equal(L.parseChatResponse(L.geminiToChatResponse({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"a"' }] } }] })).ok, false);
  assert.equal(L.parseChatResponse(L.geminiToChatResponse({ candidates: [{ finishReason: 'SAFETY' }] })).ok, false);
  assert.equal(L.parseChatResponse(L.geminiToChatResponse({ promptFeedback: { blockReason: 'OTHER' } })).ok, false);
});

test('Gemini 無料枠: 費用0円、1日の件数上限で制限', () => {
  const g = Object.assign({}, L.DEFAULT_SETTINGS, { ai_provider: 'gemini', ai_daily_max_items: 3, max_items_per_run: 10 });
  assert.equal(L.estimateCost({ prompt_tokens: 1e6, completion_tokens: 1e6 }, g).cost_jpy, 0);
  assert.equal(L.budgetAllowance([], '2026-11', g, '2026-11-30').max_items, 3);
  const today = [{ timestamp: '2026-11-30T09:00:00+09:00', month: '2026-11', cost_jpy: 0 }, { timestamp: '2026-11-30T12:00:00+09:00', month: '2026-11', cost_jpy: 0 }];
  assert.equal(L.budgetAllowance(today, '2026-11', g, '2026-11-30').max_items, 1);
  assert.equal(L.budgetAllowance(today.concat(today), '2026-11', g, '2026-11-30').max_items, 0);
  assert.equal(L.budgetAllowance([], '2026-11', Object.assign({}, g, { monthly_budget_jpy: 0 }), '2026-11-30').max_items, 0, '予算0円なら停止');
});

// ---------- 対象地域 ----------
const TARGETS = L.parseTargetAreas(L.DEFAULT_SETTINGS.target_areas);

test('地域: 設定の解析（全国・県全体・県内の一部市町）', () => {
  assert.equal(TARGETS.nationwide, true);
  assert.ok(TARGETS.whole.has('広島県'));
  assert.ok(!TARGETS.whole.has('山口県'));
  assert.ok(TARGETS.partial.get('山口県').has('岩国市'));
  assert.ok(TARGETS.partial.get('山口県').has('周南市'));
  assert.ok(!TARGETS.partial.get('山口県').has('下関市'));
  assert.equal(L.parseTargetAreas('').enabled, false);
  assert.ok(L.parseTargetAreas('山口県玖珂郡和木町').partial.get('山口県').has('和木町'));
});

test('地域: 見出しから都道府県を推定（東京都の中の京都を誤検出しない）', () => {
  assert.deepEqual(L.detectPrefectures('東京都で使えるクーポン'), ['東京都']);
  assert.deepEqual(L.detectPrefectures('【愛知・一宮】年末限定の特典'), ['愛知県']);
  assert.deepEqual(L.detectPrefectures('【11月29日・30日限定】東京・足立のイベント'), []);
  assert.ok(L.detectPrefectures('都内の対象店舗で20%還元').includes('東京都'));
  assert.deepEqual(L.detectPrefectures('PayPayで最大20%戻ってくる'), []);
  assert.deepEqual(L.detectPrefectures('京都府の宿泊割'), ['京都府']);
});

test('地域: 収集時の推定（対象外の県だけなら除外、全国・不明・対象県は残す）', () => {
  assert.equal(L.prefilterRegion('東京都の子育て世帯に給付金', TARGETS).decision, 'out');
  assert.equal(L.prefilterRegion('令和８年度在宅医療現場における防犯機器等導入支援事業 東京都', TARGETS).decision, 'out');
  assert.equal(L.prefilterRegion('広島県で使えるプレミアム商品券', TARGETS).decision, 'in');
  assert.equal(L.prefilterRegion('山口県周南市のキャッシュレス還元', TARGETS).decision, 'in');
  assert.equal(L.prefilterRegion('ドコモ、dポイント20%還元', TARGETS).decision, 'unknown');
  assert.equal(L.prefilterRegion('東京都の企業が全国で使えるクーポンを配布', TARGETS).decision, 'in', '全国向けは残す');
  assert.equal(L.prefilterRegion('東京都のクーポン', L.parseTargetAreas('')).decision, 'in', '設定が空なら絞り込まない');
});

test('地域: AI 抽出結果との照合（山口県は東部の市町と県全体だけ）', () => {
  assert.equal(L.matchArea('nationwide', [], TARGETS).decision, 'in');
  assert.equal(L.matchArea('online', [], TARGETS).decision, 'in');
  assert.equal(L.matchArea('regional', [{ prefecture: '広島県', municipality: '福山市' }], TARGETS).decision, 'in');
  assert.equal(L.matchArea('regional', [{ prefecture: '山口県', municipality: null }], TARGETS).decision, 'in', '県全体のキャンペーン');
  assert.equal(L.matchArea('regional', [{ prefecture: '山口県', municipality: '岩国市' }], TARGETS).decision, 'in');
  assert.equal(L.matchArea('regional', [{ prefecture: '山口県', municipality: '下関市' }], TARGETS).decision, 'out', '山口県西部は対象外');
  assert.equal(L.matchArea('regional', [{ prefecture: '東京都', municipality: null }], TARGETS).decision, 'out');
  assert.equal(L.matchArea('regional', [{ prefecture: '東京都', municipality: null }, { prefecture: '広島県', municipality: null }], TARGETS).decision, 'in');
  assert.equal(L.matchArea('unknown', [], TARGETS).decision, 'unknown');
  assert.equal(L.matchArea('regional', [{ prefecture: '東京', municipality: null }], TARGETS).decision, 'out', '略称も解釈');
});

test('地域: AI の地域の根拠が本文にないときは「不明」扱い', () => {
  const src = 'Aペイは東京都内の対象店舗で1,000円を還元する。';
  const base = { is_savings_offer: true, campaign_name: 'x', rewards: [{ kind: 'cash', amount_yen: 1000, evidence: '対象店舗で1,000円を還元する' }] };
  const ok = L.validateExtraction(Object.assign({}, base, { area_scope: 'regional', areas: [{ prefecture: '東京都', municipality: null }], area_evidence: '東京都内の対象店舗' }), { sourceText: src });
  assert.equal(ok.data.area_scope, 'regional');
  const bad = L.validateExtraction(Object.assign({}, base, { area_scope: 'regional', areas: [{ prefecture: '広島県', municipality: null }], area_evidence: '広島県内の対象店舗' }), { sourceText: src });
  assert.equal(bad.data.area_scope, 'unknown');
  assert.ok(bad.issues.some((i) => /対象地域の根拠/.test(i)));
  const junk = L.validateExtraction(Object.assign({}, base, { area_scope: 'regional', areas: [{ prefecture: 'ニューヨーク', municipality: null }] }), { sourceText: src });
  assert.equal(junk.data.areas.length, 0);
});

test('地域: 対象地域内の地域限定キャンペーンは利用可能性を下げない', () => {
  const d = { is_savings_offer: true, campaign_name: 'x', rewards: [{ kind: 'cash', amount_yen: 1000 }], spend_type: 'none', steps: [], audience: 'regional', key_conditions: [], confidence: 'high' };
  const c = { settings: L.DEFAULT_SETTINGS, today: '2026-11-30', publishedDate: '2026-11-30', officialStatus: 'verified' };
  assert.equal(L.evaluate(d, c).breakdown.availability, 7);
  assert.equal(L.evaluate(d, Object.assign({ areaDecision: 'in' }, c)).breakdown.availability, 15);
});
