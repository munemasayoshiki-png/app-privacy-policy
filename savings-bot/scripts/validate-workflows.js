'use strict';
// workflows/*.json の構造検証（CI・テストからも利用）
// 使い方: node scripts/validate-workflows.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const WF_DIR = path.join(ROOT, 'workflows');

const ALLOWED_TYPES = {
  'n8n-nodes-base.manualTrigger': [1],
  'n8n-nodes-base.scheduleTrigger': [1.2],
  'n8n-nodes-base.errorTrigger': [1],
  'n8n-nodes-base.set': [3.4],
  'n8n-nodes-base.googleSheets': [4.5],
  'n8n-nodes-base.httpRequest': [4.2],
  'n8n-nodes-base.code': [2],
  'n8n-nodes-base.stickyNote': [1],
};
const TRIGGERS = ['n8n-nodes-base.manualTrigger', 'n8n-nodes-base.scheduleTrigger', 'n8n-nodes-base.errorTrigger'];
const SECRET_PATTERNS = [/sk-[A-Za-z0-9_-]{20,}/, /sk-proj-[A-Za-z0-9_-]{10,}/, /AIza[0-9A-Za-z_-]{30,}/, /ya29\.[0-9A-Za-z_-]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /xox[bp]-[0-9A-Za-z-]{10,}/, /ghp_[0-9A-Za-z]{30,}/];

function validateWorkflow(wf, file) {
  const errors = [];
  const err = (m) => errors.push(`${file}: ${m}`);
  if (!wf || typeof wf !== 'object') { err('JSON がオブジェクトではない'); return errors; }
  for (const k of ['name', 'nodes', 'connections', 'settings']) if (!(k in wf)) err(`${k} がない`);
  if (!Array.isArray(wf.nodes)) return errors;
  if (wf.settings && wf.settings.timezone !== 'Asia/Tokyo') err('timezone が Asia/Tokyo ではない');
  if (wf.settings && wf.settings.executionOrder !== 'v1') err('executionOrder が v1 ではない');
  if (wf.active !== false) err('インポート直後は無効(active=false)にする');

  const names = new Set();
  const ids = new Set();
  for (const n of wf.nodes) {
    if (names.has(n.name)) err(`ノード名が重複: ${n.name}`);
    if (ids.has(n.id)) err(`ノード ID が重複: ${n.id}`);
    names.add(n.name); ids.add(n.id);
    if (!ALLOWED_TYPES[n.type]) err(`未検証のノード種別: ${n.type}`);
    else if (!ALLOWED_TYPES[n.type].includes(n.typeVersion)) err(`${n.name}: typeVersion ${n.typeVersion} は未検証`);
    if (!Array.isArray(n.position) || n.position.length !== 2) err(`${n.name}: position が不正`);
    if (n.credentials) {
      for (const [type, c] of Object.entries(n.credentials)) {
        const keys = Object.keys(c).filter((k) => k !== 'name' && k !== 'id');
        if (keys.length) err(`${n.name}: 認証情報 ${type} に名前以外の値が含まれる`);
      }
    }
    if (n.type === 'n8n-nodes-base.code') {
      try {
        // Code ノードはトップレベル return を許すので async 関数として構文確認
        new Function('$input', '$', `return (async () => {\n${n.parameters.jsCode}\n})();`);
      } catch (e) { err(`${n.name}: jsCode の構文エラー: ${e.message}`); }
    }
    if (n.type === 'n8n-nodes-base.googleSheets') {
      const p = n.parameters;
      if (!p.documentId || !/Config/.test(p.documentId.value)) err(`${n.name}: documentId は Config ノードを参照する`);
      if (['append', 'update'].includes(p.operation) && (!p.options || p.options.cellFormat !== 'RAW')) err(`${n.name}: 数式インジェクション防止のため cellFormat=RAW にする`);
      if (p.operation === 'update' && !(p.columns && p.columns.matchingColumns && p.columns.matchingColumns.length)) err(`${n.name}: matchingColumns がない`);
      if (p.operation === 'read' && !n.alwaysOutputData) err(`${n.name}: 空シートでも後続を動かすため alwaysOutputData=true にする`);
    }
    if (n.type === 'n8n-nodes-base.httpRequest') {
      if (n.onError !== 'continueRegularOutput') err(`${n.name}: 取得失敗を記録するため onError=continueRegularOutput にする`);
      if (/api\.openai\.com/.test(n.parameters.url) && n.parameters.nodeCredentialType !== 'openAiApi') err(`${n.name}: OpenAI は n8n 認証情報で認証する`);
    }
  }
  const raw = JSON.stringify(wf);
  for (const re of SECRET_PATTERNS) if (re.test(raw)) err(`秘密情報らしき文字列を検出: ${re}`);
  if (/"(api[_-]?key|password|secret|token)"\s*:\s*"[^"=][^"]{6,}"/i.test(raw)) err('API キー・パスワードらしき値を検出');

  // 接続
  for (const [from, c] of Object.entries(wf.connections || {})) {
    if (!names.has(from)) err(`接続元がない: ${from}`);
    for (const outs of (c.main || [])) for (const t of outs || []) if (!names.has(t.node)) err(`接続先がない: ${from} → ${t.node}`);
  }
  // トリガーから到達可能か
  const reach = new Set();
  const stack = wf.nodes.filter((n) => TRIGGERS.includes(n.type)).map((n) => n.name);
  if (stack.length === 0) err('トリガーがない');
  while (stack.length) {
    const cur = stack.pop();
    if (reach.has(cur)) continue;
    reach.add(cur);
    const c = wf.connections[cur];
    if (c) for (const outs of c.main || []) for (const t of outs || []) stack.push(t.node);
  }
  for (const n of wf.nodes) if (n.type !== 'n8n-nodes-base.stickyNote' && !reach.has(n.name)) err(`到達できないノード: ${n.name}`);
  return errors;
}

function validateAll() {
  const files = fs.readdirSync(WF_DIR).filter((f) => f.endsWith('.json'));
  const errors = [];
  const { buildA, buildB, buildC, buildE } = require('./build-workflows');
  const fresh = { 'A_collect.json': buildA(), 'B_analyze.json': buildB(), 'C_approval.json': buildC(), 'E_error_logger.json': buildE() };
  for (const f of files) {
    const text = fs.readFileSync(path.join(WF_DIR, f), 'utf8');
    let wf;
    try { wf = JSON.parse(text); } catch (e) { errors.push(`${f}: JSON として不正: ${e.message}`); continue; }
    errors.push(...validateWorkflow(wf, f));
    if (fresh[f] && JSON.stringify(fresh[f], null, 2) + '\n' !== text) errors.push(`${f}: ソースと不一致（npm run build を実行）`);
  }
  for (const f of Object.keys(fresh)) if (!files.includes(f)) errors.push(`${f}: 未生成`);
  const prompts = require('./build-prompts').generate();
  if (fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'prompts_data.js'), 'utf8') !== prompts) errors.push('prompts_data.js が prompts/ と不一致（npm run build を実行）');
  return { files, errors };
}

if (require.main === module) {
  const { files, errors } = validateAll();
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  console.log(`OK: ${files.join(', ')}`);
}
module.exports = { validateWorkflow, validateAll };
