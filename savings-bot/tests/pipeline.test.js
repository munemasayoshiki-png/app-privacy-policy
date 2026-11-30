'use strict';
// エンドツーエンド（モック）テスト：生成済み workflows/*.json の Code ノードを実際に実行する
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { MemorySheets, runWorkflow } = require('./helpers/n8n-sim');
const { SHEETS } = require('../scripts/lib/sheets');
const L = require('../scripts/lib');
const F = require('./fixtures');

const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'workflows', f), 'utf8'));
const WF_A = load('A_collect.json');
const WF_B = load('B_analyze.json');
const WF_C = load('C_approval.json');
const WF_E = load('E_error_logger.json');

function freshSheets(extraSettings) {
  const settingsRows = Object.entries(Object.assign({ monthly_budget_jpy: 1000 }, extraSettings || {})).map(([key, value]) => ({ key, value, description: '' }));
  return new MemorySheets({
    items: { header: SHEETS.items, rows: [] },
    sources: { header: SHEETS.sources, rows: F.SOURCES },
    settings: { header: SHEETS.settings, rows: settingsRows },
    errors: { header: SHEETS.errors, rows: [] },
    run_log: { header: SHEETS.run_log, rows: [] },
    cost_log: { header: SHEETS.cost_log, rows: [] },
  });
}

// HTTP モック
function makeHttp(opts) {
  const o = Object.assign({ ai: F.aiGood(), calls: [] }, opts || {});
  const fn = async (url, item, node, body) => {
    o.calls.push(url);
    if (url === 'https://media.example.com/rss.xml') return F.httpOk(F.rss2());
    if (url === 'https://press.example.jp/index.rdf') return F.httpOk(F.rdf());
    if (url.startsWith('https://api.jgrants-portal.go.jp/exp/v1/public/subsidies?')) return F.httpOk(F.jgrants());
    if (url === 'https://broken.example.com/rss') return F.httpOk('<html><body>メンテナンス中</body></html>', 503);
    if (url.endsWith('/robots.txt')) {
      if (url.includes('blocked.example')) return F.httpOk('User-agent: *\nDisallow: /\n');
      return F.httpOk('', 404);
    }
    if (url.startsWith('https://media.example.com/news/')) return F.httpOk(F.articleHtml());
    if (url === 'https://www.apay.example.co.jp/campaign/conveni20') return F.httpOk(F.officialHtml());
    if (url.startsWith('https://press.example.jp/r/')) return F.httpOk('<html><body><p>Bモバイルは他社からの乗り換えで5,000ポイント（Bポイント）を進呈します。</p></body></html>');
    if (url.startsWith('https://api.jgrants-portal.go.jp/exp/v1/public/subsidies/id/')) return F.httpOk(JSON.stringify({ result: [{ title: '省エネ家電買替補助金', detail: '<p>家電の買替に最大5万円</p>', target_area_search: '東京都' }] }));
    if (url === 'https://api.openai.com/v1/chat/completions') {
      assert.ok(node.credentials && node.credentials.openAiApi, 'OpenAI 認証情報を使う');
      const user = body.messages[1].content;
      if (o.aiError) return { error: { message: 'Rate limit reached' } };
      if (/Aペイ/.test(user)) return F.chatResponse(o.ai);
      return F.chatResponse({ is_savings_offer: false, not_offer_reason: 'テスト: 節約情報ではない', genre: 'other', rewards: [], steps: [], key_conditions: [], risks: [], missing_info: [], confidence: 'high' });
    }
    throw new Error(`想定外のURL: ${url}`);
  };
  fn.state = o;
  return fn;
}

test('Workflow A: 取得・フィルタ・重複排除・エラー記録、再実行で重複しない', async () => {
  const sheets = freshSheets();
  const http = makeHttp();
  const r1 = await runWorkflow(WF_A, { sheets, http, spreadsheetId: 'test' });
  assert.ok(r1.order.includes('Append Items'));
  const items = sheets.read('items');
  const titles = items.map((i) => i.title);
  assert.ok(titles.includes('Aペイ、コンビニで最大20％還元キャンペーン'));
  assert.ok(titles.includes('Bモバイル、乗り換えで5,000ポイントプレゼント'));
  assert.ok(titles.includes('省エネ家電買替補助金'));
  assert.ok(!titles.includes('終了済み補助金'), '受付終了済みは除外');
  assert.ok(!titles.includes('都内中小企業向け設備補助金'), '対象地域外（東京都）は除外');
  assert.match(sheets.read('run_log')[0].summary, /対象地域外で除外/);
  assert.ok(!titles.some((t) => /新型スマートフォン/.test(t)), 'キーワード対象外は除外');
  assert.ok(!titles.some((t) => /ウェビナー/.test(t)), '除外キーワード');
  assert.ok(!titles.some((t) => /古いポイント/.test(t)), '古い記事は除外');
  assert.equal(titles.filter((t) => /Aペイ/.test(t)).length, 1, '類似記事は1件に');
  assert.ok(items.every((i) => i.status === '未評価' && i.item_id && i.dedup_key && /\+09:00$/.test(i.fetched_at)));
  assert.ok(!sheets.sheets.sources.rows.find((s) => s.source_id === 'disabled_test').last_fetched_at, '無効な情報源は取得しない');
  // 取得失敗の記録
  const errs = sheets.read('errors');
  assert.ok(errs.some((e) => e.source_id === 'broken_test' && /HTTP 503/.test(e.message)));
  const broken = sheets.sheets.sources.rows.find((s) => s.source_id === 'broken_test');
  assert.equal(broken.last_status, 'エラー');
  assert.equal(Number(broken.consecutive_failures), 1);
  assert.equal(sheets.read('run_log').length, 1);

  // 再実行（取得間隔を無視させるため last_fetched_at をクリア）
  for (const s of sheets.sheets.sources.rows) s.last_fetched_at = '';
  const before = sheets.read('items').length;
  await runWorkflow(WF_A, { sheets, http, spreadsheetId: 'test' });
  assert.equal(sheets.read('items').length, before, '再実行で重複登録しない');
  assert.equal(Number(sheets.sheets.sources.rows.find((s) => s.source_id === 'broken_test').consecutive_failures), 2);

  // 取得間隔内の再実行は取得しない
  http.state.calls.length = 0;
  await runWorkflow(WF_A, { sheets, http, spreadsheetId: 'test' });
  assert.equal(http.state.calls.length, 0, '取得間隔内は HTTP を送らない');
});

test('Workflow B: robots確認 → AI抽出 → 根拠検証 → 公式照合 → 採点 → 投稿案', async () => {
  const sheets = freshSheets();
  const http = makeHttp();
  await runWorkflow(WF_A, { sheets, http, spreadsheetId: 'test' });
  await runWorkflow(WF_B, { sheets, http, spreadsheetId: 'test' });
  const items = sheets.read('items');
  const a = items.find((i) => /Aペイ/.test(i.title));
  assert.equal(a.status, '承認待ち', a.review_note + ' / ' + a.validation_issues);
  assert.match(a.official_status, /^verified/);
  assert.equal(a.official_url, 'https://www.apay.example.co.jp/campaign/conveni20');
  // 20%還元・上限1,000ポイント（期間限定 0.7 換算）= 700円
  assert.equal(Number(a.net_savings_yen), 700);
  assert.ok(['S', 'A', 'B', 'C'].includes(a.rank));
  assert.ok(Number(a.score) >= 0 && Number(a.score) <= 100);
  assert.ok(L.weightedLength(a.post_text) <= 280);
  assert.equal(Number(a.post_length), L.weightedLength(a.post_text));
  assert.ok(a.post_text.includes('https://www.apay.example.co.jp/campaign/conveni20'), '根拠URLを投稿に含む');
  assert.match(a.post_text, /最大約700円（5,000円利用時）/);
  assert.ok(a.campaign_key);
  const scen = JSON.parse(a.scenarios_json);
  assert.ok(scen.some((s) => /額面/.test(s.name) && s.net_savings_yen === 1000));
  // 節約情報ではないものは自動却下
  const b = items.find((i) => /Bモバイル/.test(i.title));
  assert.equal(b.status, '却下');
  assert.match(b.reject_reason, /自動判定/);
  // 費用記録
  const cost = sheets.read('cost_log');
  assert.equal(cost.length, items.length);
  assert.ok(cost.every((c) => Number(c.cost_jpy) > 0 && /^\d{4}-\d{2}$/.test(c.month)));
  // B の再実行：未評価が残っていないので何もしない
  const calls = http.state.calls.length;
  await runWorkflow(WF_B, { sheets, http, spreadsheetId: 'test' });
  assert.equal(http.state.calls.length, calls, '評価済みを再評価しない');
  assert.equal(sheets.read('cost_log').length, cost.length);
});

test('Workflow B: AI が数値・URLを捏造しても高評価にならない', async () => {
  const sheets = freshSheets();
  const http = makeHttp({ ai: F.aiFabricated() });
  await runWorkflow(WF_A, { sheets, http, spreadsheetId: 'test' });
  await runWorkflow(WF_B, { sheets, http, spreadsheetId: 'test' });
  const a = sheets.read('items').find((i) => /Aペイ/.test(i.title));
  assert.equal(a.status, '要確認');
  assert.equal(a.rank, '要確認');
  assert.equal(a.net_savings_yen, '');
  assert.equal(a.post_text, '', '評価不能なら投稿案を作らない');
  assert.match(a.validation_issues, /根拠の引用が本文に見つからない/);
  assert.match(a.validation_issues, /公式URLが本文のリンクに存在しない/);
  assert.ok(!http.state.calls.includes('https://fake-official.example.com/campaign'), '捏造URLにはアクセスしない');
});

test('Workflow B: OpenAI エラーはエラー状態で記録し、C で再試行に戻る', async () => {
  const sheets = freshSheets();
  const http = makeHttp({ aiError: true });
  await runWorkflow(WF_A, { sheets, http, spreadsheetId: 'test' });
  await runWorkflow(WF_B, { sheets, http, spreadsheetId: 'test' });
  const items = sheets.read('items');
  assert.ok(items.every((i) => i.status === 'エラー' && Number(i.retry_count) === 1 && /Rate limit/.test(i.error_message)));
  assert.ok(sheets.read('errors').some((e) => e.workflow === 'B_analyze' && e.stage === 'ai'));
  await runWorkflow(WF_C, { sheets, http, spreadsheetId: 'test' });
  assert.ok(sheets.read('items').every((i) => i.status === '未評価'));
});

test('Workflow B: robots.txt で禁止されたページは取得しない', async () => {
  const sheets = freshSheets();
  sheets.sheets.items.rows.push({ item_id: 'itm_blocked', status: '未評価', title: 'Aペイ、テスト還元', link: 'https://blocked.example.com/a', fetch_url: 'https://blocked.example.com/a', description: 'Aペイは決済額の20%をAポイントで還元するキャンペーンを実施する', source_trust: 'media', source_id: 'x', published_at: '' });
  const http = makeHttp();
  await runWorkflow(WF_B, { sheets, http, spreadsheetId: 'test' });
  assert.ok(!http.state.calls.includes('https://blocked.example.com/a'));
  const r = sheets.read('items').find((i) => i.item_id === 'itm_blocked');
  assert.notEqual(r.status, '未評価');
  assert.notEqual(r.status, '承認待ち', '公式未確認なので承認待ちにしない');
});

test('Workflow B: 月次予算に達したら AI を呼ばない', async () => {
  const sheets = freshSheets({ monthly_budget_jpy: 1 });
  sheets.sheets.cost_log.rows.push({ month: L.jstMonth(new Date()), cost_jpy: 5 });
  const http = makeHttp();
  await runWorkflow(WF_A, { sheets, http, spreadsheetId: 'test' });
  http.state.calls.length = 0;
  await runWorkflow(WF_B, { sheets, http, spreadsheetId: 'test' });
  assert.ok(!http.state.calls.includes('https://api.openai.com/v1/chat/completions'));
  assert.ok(sheets.read('items').every((i) => i.status === '未評価'));
});

test('Workflow C: 人間の承認 → ハッシュ記録、本文変更で差し戻し、期限切れ判定', async () => {
  const sheets = freshSheets();
  const http = makeHttp();
  await runWorkflow(WF_A, { sheets, http, spreadsheetId: 'test' });
  await runWorkflow(WF_B, { sheets, http, spreadsheetId: 'test' });
  const row = sheets.sheets.items.rows.find((r) => /Aペイ/.test(r.title));
  row.status = '承認済み'; row.approved_by = 'YM';
  await runWorkflow(WF_C, { sheets, http, spreadsheetId: 'test' });
  assert.equal(row.status, '承認済み');
  assert.equal(row.approved_text_hash, L.textHash(row.post_text));
  assert.equal(L.canAutoPost(row, L.jstDate(new Date())).ok, true);
  row.post_text += '（編集）';
  await runWorkflow(WF_C, { sheets, http, spreadsheetId: 'test' });
  assert.equal(row.status, '承認待ち');
  row.end_date = '2020-01-01';
  await runWorkflow(WF_C, { sheets, http, spreadsheetId: 'test' });
  assert.equal(row.status, '期限切れ');
  const log = sheets.read('run_log').filter((r) => r.workflow === 'C_approval');
  assert.equal(log.length, 3);
  assert.match(log[0].summary, /今月のAI費用/);
});

test('Workflow E: エラー内容を errors シートに記録する', async () => {
  const sheets = freshSheets();
  await runWorkflow(WF_E, { sheets, http: async () => ({}), spreadsheetId: 'test', triggerData: [{ execution: { id: '123', mode: 'trigger', error: { message: 'Sheets API quota exceeded' }, lastNodeExecuted: 'Read Items' }, workflow: { id: 'w', name: 'Savings A - Collect' } }] });
  const e = sheets.read('errors');
  assert.equal(e.length, 1);
  assert.match(e[0].message, /quota/);
  assert.equal(e[0].stage, 'Read Items');
});

test('Workflow B: AI が対象地域を「東京都のみ」と判定したら自動で却下、広島県なら承認待ち', async () => {
  for (const [pref, expected] of [['東京都', '却下'], ['広島県', '承認待ち']]) {
    const sheets = freshSheets();
    const ai = Object.assign(F.aiGood(), { area_scope: 'regional', areas: [{ prefecture: pref, municipality: null }], area_evidence: `${pref}内の対象店舗に限る` });
    const base = makeHttp({ ai });
    const http = async (url, item, node, body) => {
      if (url.startsWith('https://media.example.com/news/')) return F.httpOk(F.articleHtml().replace('</article>', `<p>${pref}内の対象店舗に限る。</p></article>`));
      return base(url, item, node, body);
    };
    http.state = base.state;
    await runWorkflow(WF_A, { sheets, http, spreadsheetId: 'test' });
    await runWorkflow(WF_B, { sheets, http, spreadsheetId: 'test' });
    const a = sheets.read('items').find((i) => /Aペイ/.test(i.title));
    assert.equal(a.status, expected, `${pref}: ${a.reject_reason} ${a.review_note}`);
    if (expected === '却下') assert.match(a.reject_reason, /対象地域外（東京都）/);
    else assert.match(a.audience, /地域:広島県/);
  }
});
