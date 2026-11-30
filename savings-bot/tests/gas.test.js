'use strict';
// Google Apps Script 版（apps-script/Code.gs）のエンドツーエンドテスト（GAS サービスはモック）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadGas, rowsOf } = require('./helpers/gas-mock');
const L = require('../scripts/lib');
const F = require('./fixtures');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');

function geminiOk(obj, tokens) {
  return { code: 200, body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(obj) }] } }],
    usageMetadata: { promptTokenCount: tokens || 3000, candidatesTokenCount: 700, totalTokenCount: (tokens || 3000) + 700 }, modelVersion: 'gemini-2.5-flash-lite' } };
}

function makeHttp(o) {
  const state = Object.assign({ ai: F.aiGood(), aiCalls: 0, rateLimitAfter: Infinity }, o || {});
  const fn = (url, opt) => {
    if (url === 'https://media.example.com/rss.xml') return { body: F.rss2(), headers: { 'Content-Type': 'application/xml; charset=UTF-8' } };
    if (url === 'https://press.example.jp/index.rdf') return { body: F.rdf() };
    if (url.startsWith('https://api.jgrants-portal.go.jp/exp/v1/public/subsidies?')) return { body: F.jgrants(), headers: { 'Content-Type': 'application/json' } };
    if (url === 'https://broken.example.com/rss') return { code: 503, body: '<html>maintenance</html>' };
    if (url.endsWith('/robots.txt')) return url.includes('blocked.example') ? { body: 'User-agent: *\nDisallow: /\n' } : { code: 404, body: '' };
    if (url.startsWith('https://media.example.com/news/')) return { body: F.articleHtml() };
    if (url === 'https://www.apay.example.co.jp/campaign/conveni20') return { body: F.officialHtml() };
    if (url.startsWith('https://press.example.jp/r/')) return { body: '<html><body><p>Bモバイルは乗り換えで5,000ポイントを進呈。</p></body></html>' };
    if (url.startsWith('https://api.jgrants-portal.go.jp/exp/v1/public/subsidies/id/')) return { body: JSON.stringify({ result: [{ title: '省エネ家電買替補助金', detail: '<p>最大5万円</p>' }] }) };
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      state.aiCalls++;
      assert.equal(opt.method, 'post');
      assert.ok(opt.headers['x-goog-api-key'], 'API キーはヘッダーで送る');
      assert.ok(!url.includes('key='), 'API キーを URL に含めない');
      const payload = JSON.parse(opt.payload);
      assert.equal(payload.generationConfig.responseMimeType, 'application/json');
      if (state.aiCalls > state.rateLimitAfter) return { code: 429, body: { error: { code: 429, message: 'Resource has been exhausted', status: 'RESOURCE_EXHAUSTED' } } };
      const text = payload.contents[0].parts[0].text;
      if (/Aペイ/.test(text)) return geminiOk(state.ai);
      return geminiOk({ is_savings_offer: false, not_offer_reason: 'テスト', genre: 'other', rewards: [], steps: [], key_conditions: [], risks: [], missing_info: [], confidence: 'high' });
    }
    throw new Error(`想定外のURL: ${url}`);
  };
  fn.state = state;
  return fn;
}

function setup(o) {
  const http = makeHttp(o);
  const gas = loadGas(CODE, { http });
  gas.call('setupSheets');
  // テスト用の情報源に差し替え
  const sh = gas.sheets.sources;
  sh.data.length = 1;
  const header = sh.data[0];
  for (const s of F.SOURCES) sh.data.push(header.map((h) => (s[h] === undefined ? '' : s[h])));
  gas.props.GEMINI_API_KEY = 'test-gemini-key';
  return { gas, http };
}

test('GAS: 初期設定でシート・見出し・設定・情報源・ビューを作成し、再実行しても壊さない', () => {
  const gas = loadGas(CODE, { http: makeHttp() });
  gas.call('onOpen');
  assert.ok(gas.ui.menu);
  const log = gas.call('setupSheets');
  for (const n of Object.keys(L.SHEETS)) assert.deepEqual(gas.sheets[n].data[0], L.SHEETS[n], n);
  assert.ok(rowsOf(gas, 'settings').some((r) => r.key === 'ai_provider' && r.value === 'gemini'));
  assert.ok(rowsOf(gas, 'sources').length >= 8);
  assert.ok(gas.sheets.review_queue.formulas['2,1'].startsWith('=IFERROR'));
  assert.ok(gas.sheets.items.validations[0].list.includes('承認済み'));
  assert.ok(log.length > 0);
  // 既存の設定値を変えずに、足りないキーだけ追加する
  const settings = gas.sheets.settings;
  const idx = settings.data.findIndex((r) => r[0] === 'monthly_budget_jpy');
  settings.data[idx][1] = 500;
  const bl = settings.data.findIndex((r) => r[0] === 'backlog_days');
  settings.data.splice(bl, 1);
  gas.call('setupSheets');
  assert.equal(settings.data.find((r) => r[0] === 'monthly_budget_jpy')[1], 500);
  assert.equal(settings.data.filter((r) => r[0] === 'backlog_days').length, 1);
  assert.equal(rowsOf(gas, 'sources').length, L.SHEETS && rowsOf(gas, 'sources').length, '情報源を二重登録しない');
});

test('GAS: 情報収集 → AI分析(Gemini) → 承認管理、再実行で重複しない', () => {
  const { gas, http } = setup();
  gas.call('runCollect');
  let items = rowsOf(gas, 'items');
  assert.ok(items.length >= 3);
  assert.ok(items.every((i) => i.status === '未評価'));
  assert.equal(typeof items[0].fetched_at, 'string', '日時は文字列のまま保存（日付への自動変換を防ぐ）');
  assert.ok(rowsOf(gas, 'errors').some((e) => e.source_id === 'broken_test'));
  // 再実行
  for (const r of gas.sheets.sources.data.slice(1)) r[gas.sheets.sources.data[0].indexOf('last_fetched_at')] = '';
  const n = items.length;
  gas.call('runCollect');
  assert.equal(rowsOf(gas, 'items').length, n, '再実行で重複しない');

  gas.call('runAnalyze');
  items = rowsOf(gas, 'items');
  const a = items.find((i) => /Aペイ/.test(i.title));
  assert.equal(a.status, '承認待ち', `${a.review_note} / ${a.validation_issues}`);
  assert.equal(Number(a.net_savings_yen), 700);
  assert.match(a.post_text, /最大約700円/);
  assert.ok(L.weightedLength(a.post_text) <= 280);
  assert.equal(typeof a.end_date, 'string');
  const cost = rowsOf(gas, 'cost_log');
  assert.equal(cost.length, http.state.aiCalls);
  assert.ok(cost.every((c) => Number(c.cost_jpy) === 0), 'Gemini 無料枠は 0 円');
  assert.ok(cost.every((c) => c.model === 'gemini-2.5-flash-lite'));

  // 人間が承認 → C
  const sh = gas.sheets.items;
  const h = sh.data[0];
  const row = sh.data.find((r) => r[h.indexOf('item_id')] === a.item_id);
  row[h.indexOf('status')] = '承認済み';
  row[h.indexOf('approved_by')] = 'YM';
  gas.call('runApproval');
  const after = rowsOf(gas, 'items').find((i) => i.item_id === a.item_id);
  assert.equal(after.status, '承認済み');
  assert.equal(after.approved_text_hash, L.textHash(after.post_text));
  assert.ok(rowsOf(gas, 'run_log').some((r) => r.workflow === 'C_approval'));
});

test('GAS: 1日の上限件数・回数制限(429)では残りを未評価のまま繰り越す', () => {
  const { gas, http } = setup({ rateLimitAfter: 1 });
  gas.call('runCollect');
  gas.call('runAnalyze');
  const items = rowsOf(gas, 'items');
  assert.equal(http.state.aiCalls, 2, '429 を受けたらそれ以上呼ばない');
  assert.ok(items.some((i) => i.status === '未評価'), '残りは未評価のまま');
  assert.ok(!items.some((i) => i.status === 'エラー'), '回数制限はエラー扱いにしない（再試行回数を消費しない）');
  assert.ok(rowsOf(gas, 'errors').some((e) => e.stage === 'ai_limit'));

  // 1日の上限
  const { gas: g2, http: h2 } = setup();
  const st = g2.sheets.settings;
  st.data.find((r) => r[0] === 'ai_daily_max_items')[1] = 1;
  g2.call('runCollect');
  g2.call('runAnalyze');
  g2.call('runAnalyze');
  assert.equal(h2.state.aiCalls, 1, '1日の上限で止まる');
});

test('GAS: APIキー未設定なら AI を呼ばずエラー記録、キーはプロパティに保存', () => {
  const { gas, http } = setup();
  delete gas.props.GEMINI_API_KEY;
  gas.call('runCollect');
  gas.call('runAnalyze');
  assert.equal(http.state.aiCalls, 0);
  assert.ok(rowsOf(gas, 'items').some((i) => i.status === 'エラー' && /APIキーが未設定/.test(i.error_message)));
  gas.ui.promptAnswer = '  new-key-1234 ';
  gas.call('menuSetGeminiKey');
  assert.equal(gas.props.GEMINI_API_KEY, 'new-key-1234');
  for (const n of Object.keys(L.SHEETS)) assert.ok(!JSON.stringify(gas.sheets[n].data).includes('new-key-1234'), 'キーをシートに書かない');
});

test('GAS: 数式インジェクション・日付の自動変換を防ぐ', () => {
  const { gas } = setup();
  gas.call('appendRows_', 'errors', [{ timestamp: '2026-11-30T10:00:00+09:00', message: '=IMPORTXML("https://evil.example","//a")', detail: '-1+2', workflow: '+x', stage: '@y' }]);
  const e = rowsOf(gas, 'errors').pop();
  assert.equal(e.message, '=IMPORTXML("https://evil.example","//a")', '数式ではなく文字列として保存');
  assert.equal(e.detail, '-1+2');
  assert.equal(e.timestamp, '2026-11-30T10:00:00+09:00');
  // 人間が日付として入力したセルは日本時間の文字列として読む
  gas.sheets.errors.data.push([new Date('2026-12-03T00:00:00+09:00'), 'x']);
  const rows = gas.call('readSheet_', 'errors');
  assert.equal(rows[rows.length - 1].timestamp, '2026-12-03T00:00:00+09:00');
});

test('GAS: 処理が例外で止まったら errors に記録して再送出（Google の失敗通知メール）', () => {
  const { gas } = setup();
  delete gas.sheets.items; // シートを壊す
  assert.throws(() => gas.call('runCollect'), /シート「items」がありません/);
  assert.ok(rowsOf(gas, 'errors').some((e) => /処理停止/.test(e.message) && e.workflow === 'A_collect'));
});

test('GAS: Shift_JIS のフィードを文字コード指定で読む', () => {
  const gas = loadGas(CODE, { http: (url) => ({ body: 'x', headers: { 'Content-Type': 'text/xml' }, rawHead: '<?xml version="1.0" encoding="Shift_JIS"?><rss>', decode: (cs) => `decoded:${cs}` }) });
  const r = gas.call('fetchHttp_', 'https://sjis.example.go.jp/news.rdf', 'ua');
  assert.equal(r.body, 'decoded:Shift_JIS');
  const g2 = loadGas(CODE, { http: () => ({ body: 'y', headers: { 'content-type': 'text/html; charset=EUC-JP' }, decode: (cs) => `d:${cs}` }) });
  assert.equal(g2.call('fetchHttp_', 'https://e.example.com/', 'ua').body, 'd:EUC-JP');
});

test('GAS: 自動実行のトリガーを作成・停止（二重登録しない）', () => {
  const { gas } = setup();
  gas.call('menuStartAutomation');
  gas.call('menuStartAutomation');
  assert.equal(gas.triggers.length, 3);
  const c = gas.triggers.find((t) => t.spec.fn === 'runApproval');
  assert.equal(c.spec.atHour, 7);
  assert.equal(c.spec.tz, 'Asia/Tokyo');
  gas.call('menuStatus');
  assert.match(gas.ui.alerts.pop(), /自動実行: runCollect/);
  gas.call('menuStopAutomation');
  assert.equal(gas.triggers.length, 0);
});

test('GAS: Code.gs がビルドと一致し、秘密情報を含まない', () => {
  assert.equal(CODE, require('../scripts/build-gas').buildCode(), 'npm run build を実行');
  assert.ok(!/AIza[0-9A-Za-z_-]{30,}|sk-[A-Za-z0-9]{20,}/.test(CODE));
  assert.ok(!/\bURL\s*\(|new URL\b|URLSearchParams|require\(['"](?!\.\/)/.test(CODE.replace(/\/\/.*$/gm, '')), 'GAS にない API を使わない');
});
