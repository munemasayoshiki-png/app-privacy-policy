'use strict';
// n8n インポート用ワークフロー JSON を生成する。
// scripts/lib（テスト済みのロジック）と scripts/nodes（各 Code ノードの処理）を
// Code ノードの jsCode にバンドルして埋め込むため、テストしたコードとデプロイされるコードが一致する。

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LIB_DIR = path.join(ROOT, 'scripts', 'lib');
const NODES_DIR = path.join(ROOT, 'scripts', 'nodes');
const OUT_DIR = path.join(ROOT, 'workflows');

// ---------- バンドラ ----------
function collectModules(entry) {
  const mods = {};
  const visit = (name) => {
    if (mods[name]) return;
    const file = path.join(LIB_DIR, name.replace(/^\.\//, '') + '.js');
    const src = fs.readFileSync(file, 'utf8');
    mods[name] = src;
    const re = /require\(['"](\.\/[\w-]+)['"]\)/g;
    let m;
    while ((m = re.exec(src)) !== null) visit(m[1]);
  };
  visit(entry);
  return mods;
}

const ALL_LIBS = ['util', 'url', 'html', 'feed', 'robots', 'dedup', 'classify', 'xtext', 'settings', 'validate', 'scoring', 'post', 'approval', 'sheets', 'cost', 'http', 'openai_parse', 'gemini', 'region'];

function bundleLib(libs) {
  const list = libs || ALL_LIBS;
  const mods = {};
  for (const l of list) Object.assign(mods, collectModules('./' + l));
  // 必要なモジュールだけをまとめた仮想 index
  mods['./__index'] = `module.exports = Object.assign({}, ${list.map((l) => `require('./${l}')`).join(', ')});`;
  const entries = Object.keys(mods).sort().map((name) =>
    `${JSON.stringify(name)}: function (module, exports, require) {\n${mods[name]}\n}`);
  return [
    'const __LIB = (function () {',
    `  const __mods = {\n${entries.join(',\n')}\n};`,
    '  const __cache = {};',
    '  function __req(name) {',
    '    if (__cache[name]) return __cache[name].exports;',
    '    if (!__mods[name]) throw new Error("bundle: module not found " + name);',
    '    const module = { exports: {} };',
    '    __cache[name] = module;',
    '    __mods[name](module, module.exports, __req);',
    '    return module.exports;',
    '  }',
    "  return __req('./__index');",
    '})();',
  ].join('\n');
}

function codeFor(nodeFile, options, libs) {
  const body = fs.readFileSync(path.join(NODES_DIR, nodeFile), 'utf8');
  if (/require\(/.test(body)) throw new Error(`${nodeFile}: ノード本体で require は使えない（L 経由でライブラリを使う）`);
  return [
    `// 自動生成: scripts/nodes/${nodeFile} + scripts/lib（編集は元ファイルで行い npm run build）`,
    bundleLib(libs),
    'const __NODE = (function () {',
    '  const module = { exports: {} };',
    body,
    '  return module.exports;',
    '})();',
    'const __ctx = {',
    '  input: $input.all().map((i) => i.json),',
    '  node: (name) => $(name).all().map((i) => i.json),',
    '  now: new Date(),',
    '};',
    `const __out = __NODE.run(__ctx, __LIB, ${JSON.stringify(options || {})});`,
    'return __out.map((j) => ({ json: j }));',
    '',
  ].join('\n');
}

// ---------- ノード生成ヘルパ ----------
function uuidFrom(str) {
  // 決定的な UUID 風 ID（再ビルドで差分が出ないように）
  const { hashKey } = require('./lib/util');
  const h = (hashKey(str) + hashKey(str + '#')).replace(/[^0-9a-f]/g, '0').padEnd(32, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const SHEETS_CRED = { googleSheetsOAuth2Api: { name: 'Google Sheets account' } };
const OPENAI_CRED = { openAiApi: { name: 'OpenAi account' } };
const SPREADSHEET_EXPR = "={{ $('Config').first().json.spreadsheet_id }}";

function makeBuilder(wfName) {
  const nodes = [];
  const connections = {};
  let x = 0;
  const add = (node, pos) => {
    node.id = uuidFrom(`${wfName}/${node.name}`);
    node.position = pos || [x, 300];
    if (!pos) x += 240;
    nodes.push(node);
    return node.name;
  };
  const connect = (from, to, outIndex) => {
    const oi = outIndex || 0;
    connections[from] = connections[from] || { main: [] };
    while (connections[from].main.length <= oi) connections[from].main.push([]);
    connections[from].main[oi].push({ node: to, type: 'main', index: 0 });
  };
  const chain = (...names) => { for (let i = 0; i < names.length - 1; i++) connect(names[i], names[i + 1]); };
  return { nodes, connections, add, connect, chain, at: () => x, setX: (v) => { x = v; } };
}

const N = {
  manual: (name) => ({ name, type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, parameters: {} }),
  schedule: (name, interval) => ({ name, type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, parameters: { rule: { interval: [interval] } } }),
  errorTrigger: (name) => ({ name, type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, parameters: {} }),
  config: () => ({
    name: 'Config', type: 'n8n-nodes-base.set', typeVersion: 3.4,
    notes: 'spreadsheet_id に Google スプレッドシートの ID（URL の /d/ と /edit の間）を設定してください',
    parameters: {
      assignments: { assignments: [{ id: 'cfg-spreadsheet-id', name: 'spreadsheet_id', value: 'PASTE_YOUR_SPREADSHEET_ID', type: 'string' }] },
      options: {},
    },
  }),
  sheetRead: (name, sheet) => ({
    name, type: 'n8n-nodes-base.googleSheets', typeVersion: 4.5, alwaysOutputData: true, executeOnce: true,
    parameters: {
      operation: 'read',
      documentId: { __rl: true, value: SPREADSHEET_EXPR, mode: 'id' },
      sheetName: { __rl: true, value: sheet, mode: 'name' },
      options: {},
    },
    credentials: SHEETS_CRED,
  }),
  sheetAppend: (name, sheet) => ({
    name, type: 'n8n-nodes-base.googleSheets', typeVersion: 4.5,
    parameters: {
      operation: 'append',
      documentId: { __rl: true, value: SPREADSHEET_EXPR, mode: 'id' },
      sheetName: { __rl: true, value: sheet, mode: 'name' },
      columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [] },
      options: { cellFormat: 'RAW', handlingExtraData: 'ignoreIt' },
    },
    credentials: SHEETS_CRED,
  }),
  sheetUpdate: (name, sheet, key) => ({
    name, type: 'n8n-nodes-base.googleSheets', typeVersion: 4.5,
    parameters: {
      operation: 'update',
      documentId: { __rl: true, value: SPREADSHEET_EXPR, mode: 'id' },
      sheetName: { __rl: true, value: sheet, mode: 'name' },
      columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [key], schema: [] },
      options: { cellFormat: 'RAW', handlingExtraData: 'ignoreIt' },
    },
    credentials: SHEETS_CRED,
  }),
  code: (name, file, options, notes, libs) => ({
    name, type: 'n8n-nodes-base.code', typeVersion: 2, notes: notes || '',
    parameters: { mode: 'runOnceForAllItems', jsCode: codeFor(file, options, libs) },
  }),
  // 振り分け用の小さな Code ノード（ライブラリ不要）
  pick: (name, type) => ({
    name, type: 'n8n-nodes-base.code', typeVersion: 2, notes: `_type=${type} の行だけをシートへ渡す`,
    parameters: { mode: 'runOnceForAllItems', jsCode: `// _type=${type} の行だけを取り出す（scripts/nodes/pick.js と同じ処理）\nreturn $input.all().filter((i) => i.json && i.json._type === ${JSON.stringify(type)}).map((i) => ({ json: i.json.row }));\n` },
  }),
  httpGet: (name, notes) => ({
    name, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, onError: 'continueRegularOutput',
    notes: notes || 'url が空の項目は意図的に失敗させてスキップします（後段の Code ノードで判定）',
    parameters: {
      method: 'GET',
      url: '={{ $json.url }}',
      sendHeaders: true,
      headerParameters: { parameters: [{ name: 'User-Agent', value: '={{ $json.user_agent }}' }] },
      options: {
        batching: { batch: { batchSize: 1, batchInterval: 1500 } },
        redirect: { redirect: { maxRedirects: 5 } },
        response: { response: { fullResponse: true, neverError: true, responseFormat: 'text', outputPropertyName: 'body' } },
        timeout: 30000,
      },
    },
  }),
  openai: (name) => ({
    name, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, onError: 'continueRegularOutput',
    retryOnFail: true, maxTries: 3, waitBetweenTries: 5000,
    notes: 'OpenAI Chat Completions（Structured Outputs）。認証は n8n の OpenAI 認証情報を使用。skip_ai の項目は送信しない',
    parameters: {
      method: 'POST',
      url: "={{ $json.skip_ai ? '' : 'https://api.openai.com/v1/chat/completions' }}",
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'openAiApi',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: '={{ JSON.stringify($json.openai_request || {}) }}',
      options: {
        batching: { batch: { batchSize: 1, batchInterval: 500 } },
        timeout: 180000,
      },
    },
    credentials: OPENAI_CRED,
  }),
  sticky: (name, content, pos, w, h) => ({
    name, type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: pos,
    parameters: { content, width: w || 420, height: h || 260 },
  }),
};

function workflow(name, b, extra) {
  return Object.assign({
    name,
    nodes: b.nodes,
    connections: b.connections,
    active: false,
    settings: { executionOrder: 'v1', timezone: 'Asia/Tokyo', saveManualExecutions: true, saveDataErrorExecution: 'all', saveDataSuccessExecution: 'all' },
    pinData: {},
    meta: { templateCredsSetupCompleted: false },
    tags: [],
  }, extra || {});
}

// ---------- Workflow A：情報収集 ----------
function buildA() {
  const b = makeBuilder('A');
  b.add(N.sticky('説明', '## Workflow A：情報収集\n2時間ごとに sources シートの有効な情報源（RSS / jGrants API）を取得し、\n正規化・キーワードフィルタ・期限切れ除外・重複排除をして items シートに「未評価」で追加します。\n取得失敗は errors シートと sources シートの last_error に記録します。\n\n設定: Config ノードの spreadsheet_id', [-260, 0], 520, 220), [-260, 0]);
  b.add(N.schedule('Every 2 Hours', { field: 'hours', hoursInterval: 2, triggerAtMinute: 5 }), [0, 200]);
  b.add(N.manual('Manual Run'), [0, 400]);
  b.setX(240);
  b.add(N.config());
  b.add(N.sheetRead('Read Settings', 'settings'));
  b.add(N.sheetRead('Read Items', 'items'));
  b.add(N.sheetRead('Read Sources', 'sources'));
  b.add(N.code('Plan Fetch', 'collect_plan.js', {}, '有効かつ取得間隔を過ぎた情報源を選ぶ'));
  b.add(N.httpGet('Fetch Source'));
  b.add(N.code('Parse & Dedup', 'collect_parse.js', {}, '解析・正規化・フィルタ・重複排除'));
  const px = b.at();
  b.add(N.pick('Pick New Items', 'item'), [px, 100]);
  b.add(N.pick('Pick Source Status', 'source'), [px, 260]);
  b.add(N.pick('Pick Errors', 'error'), [px, 420]);
  b.add(N.pick('Pick Run Log', 'run'), [px, 580]);
  b.add(N.sheetAppend('Append Items', 'items'), [px + 240, 100]);
  b.add(N.sheetUpdate('Update Sources', 'sources', 'source_id'), [px + 240, 260]);
  b.add(N.sheetAppend('Append Errors', 'errors'), [px + 240, 420]);
  b.add(N.sheetAppend('Append Run Log', 'run_log'), [px + 240, 580]);
  b.connect('Every 2 Hours', 'Config');
  b.connect('Manual Run', 'Config');
  b.chain('Config', 'Read Settings', 'Read Items', 'Read Sources', 'Plan Fetch', 'Fetch Source', 'Parse & Dedup');
  for (const [p, s] of [['Pick New Items', 'Append Items'], ['Pick Source Status', 'Update Sources'], ['Pick Errors', 'Append Errors'], ['Pick Run Log', 'Append Run Log']]) {
    b.connect('Parse & Dedup', p); b.connect(p, s);
  }
  return workflow('Savings A - Collect', b);
}

// ---------- Workflow B：AI 分析 ----------
function buildB() {
  const b = makeBuilder('B');
  b.add(N.sticky('説明', '## Workflow B：AI分析\n3時間ごとに「未評価」を最大 max_items_per_run 件（月次予算内）選び、\nrobots.txt を確認して本文を取得 → OpenAI で条件を抽出 → 根拠の引用を検証 →\n公式ページで数値を照合 → プログラムで採点・投稿案作成 → items を更新します。\nAI は数値を抽出するだけで、計算・採点・ステータス決定はすべてプログラムが行います。\n「承認済み」「投稿済み」は人間しか設定できません。', [-260, -40], 620, 260), [-260, -40]);
  b.add(N.schedule('Every 3 Hours', { field: 'hours', hoursInterval: 3, triggerAtMinute: 20 }), [0, 300]);
  b.add(N.manual('Manual Run'), [0, 500]);
  b.setX(240);
  b.add(N.config());
  b.add(N.sheetRead('Read Settings', 'settings'));
  b.add(N.sheetRead('Read Cost Log', 'cost_log'));
  b.add(N.sheetRead('Read Items', 'items'));
  b.add(N.code('Select Targets', 'analyze_select.js', { provider: 'openai' }, '未評価を新しい順に、予算内の件数だけ選ぶ'));
  b.add(N.httpGet('Fetch robots.txt'));
  b.add(N.code('Robots Decision', 'robots_decide.js', { prev: 'Select Targets', urlField: 'fetch_url', prefix: 'page' }));
  b.add(N.httpGet('Fetch Page'));
  b.add(N.code('Build AI Request', 'analyze_build_request.js', {}, '本文抽出とOpenAIリクエスト作成（プロンプトは prompts/ から埋め込み）', ALL_LIBS.concat(['openai'])));
  b.add(N.openai('OpenAI Extract'));
  b.add(N.code('Validate Extraction', 'analyze_evaluate.js', {}, 'AI出力の根拠検証（捏造防止）と公式URLの決定'));
  b.add(N.httpGet('Fetch Official robots.txt'));
  b.add(N.code('Official Robots Decision', 'robots_decide.js', { prev: 'Validate Extraction', urlField: 'official_url', prefix: 'official' }));
  b.add(N.httpGet('Fetch Official Page'));
  b.add(N.code('Finalize', 'analyze_finalize.js', { provider: 'openai' }, '公式照合・採点・投稿案・ステータス決定'));
  const px = b.at();
  b.add(N.pick('Pick Item Updates', 'item_update'), [px, 100]);
  b.add(N.pick('Pick Cost', 'cost'), [px, 260]);
  b.add(N.pick('Pick Errors', 'error'), [px, 420]);
  b.add(N.pick('Pick Run Log', 'run'), [px, 580]);
  b.add(N.sheetUpdate('Update Items', 'items', 'item_id'), [px + 240, 100]);
  b.add(N.sheetAppend('Append Cost Log', 'cost_log'), [px + 240, 260]);
  b.add(N.sheetAppend('Append Errors', 'errors'), [px + 240, 420]);
  b.add(N.sheetAppend('Append Run Log', 'run_log'), [px + 240, 580]);
  b.connect('Every 3 Hours', 'Config');
  b.connect('Manual Run', 'Config');
  b.chain('Config', 'Read Settings', 'Read Cost Log', 'Read Items', 'Select Targets', 'Fetch robots.txt', 'Robots Decision',
    'Fetch Page', 'Build AI Request', 'OpenAI Extract', 'Validate Extraction', 'Fetch Official robots.txt',
    'Official Robots Decision', 'Fetch Official Page', 'Finalize');
  for (const [p, s] of [['Pick Item Updates', 'Update Items'], ['Pick Cost', 'Append Cost Log'], ['Pick Errors', 'Append Errors'], ['Pick Run Log', 'Append Run Log']]) {
    b.connect('Finalize', p); b.connect(p, s);
  }
  return workflow('Savings B - Analyze', b);
}

// ---------- Workflow C：承認管理 ----------
function buildC() {
  const b = makeBuilder('C');
  b.add(N.sticky('説明', '## Workflow C：承認管理\n毎日 7:10（日本時間）と手動実行で、期限切れ判定・承認ガード（承認者必須、\n承認後の本文変更検知）・重複投稿防止・エラー再試行・日次集計を行います。\n\nX への投稿は手動です。このワークフローは投稿しません。', [-260, 0], 560, 220), [-260, 0]);
  b.add(N.schedule('Daily 07:10', { field: 'days', daysInterval: 1, triggerAtHour: 7, triggerAtMinute: 10 }), [0, 200]);
  b.add(N.manual('Manual Run'), [0, 400]);
  b.setX(240);
  b.add(N.config());
  b.add(N.sheetRead('Read Settings', 'settings'));
  b.add(N.sheetRead('Read Cost Log', 'cost_log'));
  b.add(N.sheetRead('Read Items', 'items'));
  b.add(N.code('Manage Approvals', 'approval_manage.js'));
  const px = b.at();
  b.add(N.pick('Pick Item Updates', 'item_update'), [px, 150]);
  b.add(N.pick('Pick Errors', 'error'), [px, 320]);
  b.add(N.pick('Pick Run Log', 'run'), [px, 490]);
  b.add(N.sheetUpdate('Update Items', 'items', 'item_id'), [px + 240, 150]);
  b.add(N.sheetAppend('Append Errors', 'errors'), [px + 240, 320]);
  b.add(N.sheetAppend('Append Run Log', 'run_log'), [px + 240, 490]);
  b.connect('Daily 07:10', 'Config');
  b.connect('Manual Run', 'Config');
  b.chain('Config', 'Read Settings', 'Read Cost Log', 'Read Items', 'Manage Approvals');
  for (const [p, s] of [['Pick Item Updates', 'Update Items'], ['Pick Errors', 'Append Errors'], ['Pick Run Log', 'Append Run Log']]) {
    b.connect('Manage Approvals', p); b.connect(p, s);
  }
  return workflow('Savings C - Approval', b);
}

// ---------- Workflow E：エラー記録 ----------
function buildE() {
  const b = makeBuilder('E');
  b.add(N.sticky('説明', '## Workflow E：エラー記録\nA/B/C の Settings → Error Workflow にこのワークフローを指定すると、\nワークフローが停止した際に errors シートへ記録します。\nメール通知が必要なら Gmail ノードを追加してください（任意）。', [-260, 0], 520, 200), [-260, 0]);
  b.add(N.errorTrigger('Error Trigger'), [0, 300]);
  b.setX(240);
  b.add(N.config());
  b.add(N.code('Format Error', 'error_format.js'));
  b.add(N.pick('Pick Errors', 'error'));
  b.add(N.sheetAppend('Append Errors', 'errors'));
  b.chain('Error Trigger', 'Config', 'Format Error', 'Pick Errors', 'Append Errors');
  return workflow('Savings E - Error Logger', b);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const wfs = { 'A_collect.json': buildA(), 'B_analyze.json': buildB(), 'C_approval.json': buildC(), 'E_error_logger.json': buildE() };
  for (const [file, wf] of Object.entries(wfs)) {
    fs.writeFileSync(path.join(OUT_DIR, file), JSON.stringify(wf, null, 2) + '\n');
    console.log(`workflows/${file}: ${wf.nodes.length} nodes`);
  }
}

if (require.main === module) main();
module.exports = { buildA, buildB, buildC, buildE, codeFor, bundleLib, ALL_LIBS };
