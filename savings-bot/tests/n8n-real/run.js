'use strict';
// 本物の n8n（ローカル CLI）でワークフローを実行する統合テスト。
// - Google Sheets ノードは、ローカルのモックサーバー（メモリ上のシート）へ HTTP で読み書きするノードに置き換える
// - フィード・記事・公式ページ・OpenAI もモックサーバーが返す
// - それ以外（Code ノード・HTTP ノードの挙動・式・executeOnce・alwaysOutputData・接続）は本番と同じ JSON
//
// 使い方: N8N_BIN=/path/to/node_modules/.bin/n8n node tests/n8n-real/run.js
// 外部ネットワーク・Google・OpenAI には一切接続しない。

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { SHEETS } = require('../../scripts/lib/sheets');
const F = require('../fixtures');

const ROOT = path.join(__dirname, '..', '..');
const N8N = process.env.N8N_BIN;
if (!N8N) { console.error('N8N_BIN を指定してください'); process.exit(2); }

function startMock() {
  const state = { sheets: {}, calls: [] };
  for (const [name, header] of Object.entries(SHEETS)) state.sheets[name] = { header, rows: [] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x');
      const host = req.headers.host;
      state.calls.push(`${req.method} ${host}${u.pathname}`);
      if (process.env.N8N_TEST_VERBOSE) process.stderr.write(`[mock] ${req.method} ${host}${u.pathname}\n`);
      const send = (code, data, type) => { res.writeHead(code, { 'content-type': type || 'application/json; charset=utf-8' }); res.end(typeof data === 'string' ? data : JSON.stringify(data)); };
      const base = `http://${host}`;
      // --- モック・スプレッドシート ---
      let m = u.pathname.match(/^\/sheets\/(\w+)(?:\/(append|update))?$/);
      if (m) {
        const sh = state.sheets[m[1]];
        if (!sh) return send(404, { error: 'no sheet' });
        if (!m[2]) return send(200, sh.rows.map((r, i) => Object.assign({ row_number: i + 2 }, Object.fromEntries(sh.header.map((h) => [h, r[h] === undefined ? '' : r[h]])))));
        const item = JSON.parse(body || '{}');
        const clean = {};
        for (const h of sh.header) if (item[h] !== undefined) clean[h] = typeof item[h] === 'object' && item[h] !== null ? JSON.stringify(item[h]) : item[h];
        if (m[2] === 'append') sh.rows.push(clean);
        else { const key = u.searchParams.get('key'); const t = sh.rows.find((r) => String(r[key]) === String(item[key])); if (t) Object.assign(t, clean); }
        return send(200, { ok: true });
      }
      // --- フィード・ページ ---
      if (u.pathname === '/robots.txt') return send(404, 'not found', 'text/plain');
      if (u.pathname === '/rss.xml') return send(200, F.rss2().replace(/https:\/\/media\.example\.com/g, base), 'application/xml');
      if (u.pathname === '/broken.xml') return send(503, '<html>maintenance</html>', 'text/html');
      if (u.pathname.startsWith('/news/')) {
        const officialBase = base.replace('127.0.0.1', 'localhost');
        return send(200, F.articleHtml().replace('https://www.apay.example.co.jp', officialBase), 'text/html');
      }
      if (u.pathname === '/campaign/conveni20') return send(200, F.officialHtml(), 'text/html');
      if (u.pathname === '/v1/chat/completions') {
        if (!/^Bearer sk-test-/.test(req.headers.authorization || '')) return send(401, { error: { message: 'no auth' } });
        const reqBody = JSON.parse(body);
        const user = reqBody.messages[1].content;
        const ai = F.aiGood();
        ai.official_url = `${base.replace('127.0.0.1', 'localhost')}/campaign/conveni20`;
        if (/Aペイ/.test(user)) return send(200, F.chatResponse(ai));
        return send(200, F.chatResponse({ is_savings_offer: false, not_offer_reason: 'テスト', genre: 'other', rewards: [], steps: [], key_conditions: [], risks: [], missing_info: [], confidence: 'high' }));
      }
      return send(404, 'not found', 'text/plain');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port })));
}

// 本番 JSON をテスト用に変換（Sheets → モック HTTP、OpenAI URL → モック）
function transform(wf, port) {
  const base = `http://127.0.0.1:${port}`;
  const w = JSON.parse(JSON.stringify(wf));
  w.nodes = w.nodes.map((n) => {
    if (n.type === 'n8n-nodes-base.googleSheets') {
      const sheet = n.parameters.sheetName.value;
      const op = n.parameters.operation;
      const repl = {
        id: n.id, name: n.name, position: n.position, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
        alwaysOutputData: n.alwaysOutputData, executeOnce: n.executeOnce,
        parameters: op === 'read'
          ? { method: 'GET', url: `${base}/sheets/${sheet}`, options: {} }
          : { method: 'POST', url: `${base}/sheets/${sheet}/${op}${op === 'update' ? `?key=${n.parameters.columns.matchingColumns[0]}` : ''}`, sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json) }}', options: {} },
      };
      return repl;
    }
    if (n.type === 'n8n-nodes-base.httpRequest' && /api\.openai\.com/.test(n.parameters.url)) {
      n.parameters.url = n.parameters.url.replace('https://api.openai.com', base);
      n.credentials = { openAiApi: { id: 'testOpenAiCred01', name: 'OpenAi account' } };
    }
    return n;
  });
  // execute コマンドは手動トリガーから開始させるため、スケジュールトリガーを外す
  w.nodes = w.nodes.filter((n) => n.type !== 'n8n-nodes-base.scheduleTrigger');
  for (const k of Object.keys(w.connections)) if (!w.nodes.find((n) => n.name === k)) delete w.connections[k];
  w.id = `test${wf.name.replace(/[^A-Za-z]/g, '').slice(0, 10)}`;
  return w;
}

// 注意: execFileSync だと同一プロセス内のモックサーバーが応答できずデッドロックするため非同期で実行する
function n8n(args, env) {
  if (process.env.N8N_TEST_VERBOSE) process.stderr.write(`[n8n] ${args.join(' ')}\n`);
  return new Promise((resolve, reject) => {
    execFile(N8N, args, { env, encoding: 'utf8', timeout: Number(process.env.N8N_TEST_TIMEOUT || 300000), maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (process.env.N8N_TEST_VERBOSE && stderr) process.stderr.write(stderr);
      if (err) { err.stdout = stdout; err.stderr = stderr; reject(err); } else resolve(stdout);
    });
  });
}

async function main() {
  const { server, state, port } = await startMock();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'n8n-test-'));
  const env = Object.assign({}, process.env, {
    N8N_USER_FOLDER: home, N8N_ENCRYPTION_KEY: 'test-encryption-key-not-secret', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    N8N_DIAGNOSTICS_ENABLED: 'false', N8N_LOG_LEVEL: process.env.N8N_LOG_LEVEL || 'warn', GENERIC_TIMEZONE: 'Asia/Tokyo', DB_SQLITE_POOL_SIZE: '1',
  });
  const results = {};
  try {
    // ダミーの OpenAI 認証情報（モックサーバーは sk-test- で始まるキーだけ受け付ける）
    const credFile = path.join(home, 'creds.json');
    fs.writeFileSync(credFile, JSON.stringify([{ id: 'testOpenAiCred01', name: 'OpenAi account', type: 'openAiApi', data: { apiKey: 'sk-test-dummy', url: 'https://api.openai.com/v1' } }]));
    await n8n(['import:credentials', `--input=${credFile}`], env);
    // 情報源（モック）と設定
    state.sheets.sources.rows.push(
      { source_id: 'mock_media', enabled: 'TRUE', name: 'モックメディア', type: 'rss', url: `http://127.0.0.1:${port}/rss.xml`, trust: 'media', include_keywords: 'キャンペーン|還元|ポイント', exclude_keywords: 'ウェビナー|セミナー', max_items: 20, max_age_days: 21, fetch_interval_hours: 2 },
      { source_id: 'mock_broken', enabled: 'TRUE', name: '壊れた情報源', type: 'rss', url: `http://127.0.0.1:${port}/broken.xml`, trust: 'media', max_items: 20, fetch_interval_hours: 2 },
    );
    const only = process.env.N8N_TEST_ONLY ? process.env.N8N_TEST_ONLY.split(',') : null;
    for (const f of ['A_collect.json', 'B_analyze.json', 'C_approval.json'].filter((x) => !only || only.includes(x[0]))) {
      const wf = transform(JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', f), 'utf8')), port);
      const wfFile = path.join(home, f);
      fs.writeFileSync(wfFile, JSON.stringify(wf));
      await n8n(['import:workflow', `--input=${wfFile}`], env);
      const before = state.calls.length;
      let out = '';
      try { out = await n8n(['execute', `--id=${wf.id}`, '--rawOutput'], env); } catch (e) { out = `${e.stdout}\n${e.stderr}`; results[f] = { failed: true, out: out.slice(-3000) }; continue; }
      results[f] = { ok: true, calls: state.calls.slice(before) };
      if (f === 'A_collect.json') {
        // 再実行で重複しないこと
        for (const s of state.sheets.sources.rows) s.last_fetched_at = '';
        const count = state.sheets.items.rows.length;
        await n8n(['execute', `--id=${wf.id}`, '--rawOutput'], env);
        results.rerunA = { before: count, after: state.sheets.items.rows.length };
      }
    }
  } finally {
    server.close();
  }
  return { results, sheets: state.sheets };
}

if (require.main === module) {
  main().then((r) => {
    console.log(JSON.stringify({ results: r.results, items: r.sheets.items.rows, errors: r.sheets.errors.rows, run_log: r.sheets.run_log.rows, cost_log: r.sheets.cost_log.rows, sources: r.sheets.sources.rows }, null, 2));
  }).catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { main, transform };
