'use strict';
// 本物の n8n CLI でワークフローを実行する統合テスト（任意）
// 実行方法: N8N_BIN=/path/to/n8n npm test   （n8n 2.x は Node.js 24 以上が必要）
// N8N_BIN が未設定の場合はスキップする。
const test = require('node:test');
const assert = require('node:assert/strict');

test('本物の n8n: A → B → C をモック環境で実行', { skip: !process.env.N8N_BIN && 'N8N_BIN 未設定のためスキップ', timeout: 900000 }, async () => {
  const { main } = require('./n8n-real/run');
  const { results, sheets } = await main();
  for (const f of ['A_collect.json', 'B_analyze.json', 'C_approval.json']) assert.ok(results[f] && results[f].ok, `${f}: ${results[f] && results[f].out}`);
  assert.equal(results.rerunA.before, results.rerunA.after, '再実行で重複しない');
  const items = sheets.items.rows;
  assert.equal(items.length, 1);
  const a = items[0];
  assert.equal(a.status, '承認待ち');
  assert.equal(Number(a.net_savings_yen), 700);
  assert.match(a.official_status, /^verified/);
  assert.match(a.post_text, /最大約700円/);
  assert.ok(sheets.errors.rows.some((e) => /HTTP 503/.test(e.message)), '取得失敗を記録');
  assert.equal(sheets.cost_log.rows.length, 1);
  assert.equal(sheets.sources.rows.find((s) => s.source_id === 'mock_broken').last_status, 'エラー');
});
