'use strict';
// ワークフロー JSON の構造テスト
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateAll, validateWorkflow } = require('../scripts/validate-workflows');

test('ワークフロー: 構造・接続・認証情報・秘密情報・ビルド同期', () => {
  const { files, errors } = validateAll();
  assert.deepEqual(errors, []);
  assert.equal(files.length, 4);
});

test('ワークフロー検証: 秘密情報・壊れた接続を検出できる', () => {
  const wf = {
    name: 'x', active: false, settings: { timezone: 'Asia/Tokyo', executionOrder: 'v1' }, connections: { T: { main: [[{ node: 'Missing', type: 'main', index: 0 }]] } },
    nodes: [
      { id: '1', name: 'T', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0], parameters: {} },
      { id: '2', name: 'H', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [0, 0], parameters: { url: 'https://api.openai.com/v1', headerParameters: { parameters: [{ name: 'Authorization', value: 'Bearer sk-abcdefghijklmnopqrstuvwxyz123456' }] } } },
    ],
  };
  const errs = validateWorkflow(wf, 't.json').join('\n');
  assert.match(errs, /秘密情報/);
  assert.match(errs, /接続先がない/);
  assert.match(errs, /到達できない/);
  assert.match(errs, /onError/);
});

test('テンプレート: シート列とワークフローの列が一致', () => {
  const fs = require('fs');
  const path = require('path');
  const { SHEETS } = require('../scripts/lib/sheets');
  for (const [name, cols] of Object.entries(SHEETS)) {
    const csv = fs.readFileSync(path.join(__dirname, '..', 'templates', `${name}.csv`), 'utf8').split('\n')[0];
    assert.equal(csv, cols.join(','), name);
  }
  const gs = fs.readFileSync(path.join(__dirname, '..', 'templates', 'setup-sheets.gs'), 'utf8');
  assert.match(gs, /function setupSavingsBot/);
  assert.equal(gs, require('../scripts/build-templates').appsScript(), 'setup-sheets.gs が最新');
  // 情報源テンプレートの必須項目
  const { sourcesRows } = require('../scripts/build-templates');
  for (const s of sourcesRows()) {
    assert.ok(s.source_id && s.url && ['rss', 'jgrants'].includes(s.type) && ['official', 'primary_company', 'media'].includes(s.trust), s.source_id);
  }
});
