'use strict';
const vm = require('vm');
// テスト用の簡易 n8n 実行シミュレータ。
// workflows/*.json をそのまま読み、Code ノードの jsCode を実行する。
// Google Sheets はメモリ上のシート、HTTP はモック関数で置き換える。
// 本物の n8n での検証は tests/n8n-real.test.js（n8n がインストールされている場合のみ）で行う。

class MemorySheets {
  constructor(initial) {
    this.sheets = {};
    for (const [name, def] of Object.entries(initial || {})) this.sheets[name] = { header: def.header.slice(), rows: (def.rows || []).map((r) => Object.assign({}, r)) };
  }
  read(name) {
    const s = this.sheets[name];
    if (!s) throw new Error(`シートがない: ${name}`);
    return s.rows.map((r, i) => {
      const o = { row_number: i + 2 };
      for (const h of s.header) o[h] = r[h] === undefined ? '' : r[h];
      return o;
    });
  }
  append(name, items) {
    const s = this.sheets[name];
    if (!s) throw new Error(`シートがない: ${name}`);
    for (const it of items) {
      const row = {};
      for (const h of s.header) if (it[h] !== undefined) row[h] = cellValue(it[h]);
      s.rows.push(row);
    }
  }
  update(name, items, key) {
    const s = this.sheets[name];
    for (const it of items) {
      const target = s.rows.find((r) => String(r[key]) === String(it[key]));
      if (!target) continue;
      for (const h of s.header) if (it[h] !== undefined) target[h] = cellValue(it[h]);
    }
  }
}

function cellValue(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return v; // RAW
}

/**
 * @param {object} wf ワークフロー JSON
 * @param {object} env { sheets: MemorySheets, http: async (url, item, node) => response, spreadsheetId }
 * @returns {Promise<{ outputs: Record<string, object[]>, order: string[] }>}
 */
async function runWorkflow(wf, env, startNode) {
  const byName = Object.fromEntries(wf.nodes.map((n) => [n.name, n]));
  const outputs = {};
  const order = [];
  const start = startNode || wf.nodes.find((n) => /manualTrigger|errorTrigger/.test(n.type)).name;
  const queue = [[start, env.triggerData || [{}]]];
  while (queue.length) {
    const [name, input] = queue.shift();
    const node = byName[name];
    if (!node) throw new Error(`ノードがない: ${name}`);
    if (node.disabled) continue;
    let out = await execNode(node, input, outputs, env);
    if (node.alwaysOutputData && out.length === 0) out = [{}];
    outputs[name] = out;
    order.push(name);
    const conns = (wf.connections[name] && wf.connections[name].main && wf.connections[name].main[0]) || [];
    if (out.length === 0) continue; // n8n v1: 出力がなければ後続は実行しない
    for (const c of conns) queue.push([c.node, out]);
  }
  return { outputs, order };
}

function sheetName(node) { return node.parameters.sheetName.value; }

async function execNode(node, input, outputs, env) {
  const t = node.type;
  const items = node.executeOnce ? input.slice(0, 1) : input;
  if (/manualTrigger|scheduleTrigger/.test(t)) return [{}];
  if (/errorTrigger/.test(t)) return input;
  if (t === 'n8n-nodes-base.set') {
    const o = {};
    for (const a of node.parameters.assignments.assignments) o[a.name] = a.name === 'spreadsheet_id' && env.spreadsheetId ? env.spreadsheetId : a.value;
    return items.map(() => Object.assign({}, o));
  }
  if (t === 'n8n-nodes-base.googleSheets') {
    const op = node.parameters.operation;
    if (op === 'read') { let all = []; for (let i = 0; i < items.length; i++) all = all.concat(env.sheets.read(sheetName(node))); return all; }
    if (op === 'append') { env.sheets.append(sheetName(node), items); return items; }
    if (op === 'update') { env.sheets.update(sheetName(node), items, node.parameters.columns.matchingColumns[0]); return items; }
    throw new Error(`未対応の操作: ${op}`);
  }
  if (t === 'n8n-nodes-base.code') {
    const $input = { all: () => input.map((j) => ({ json: j })), first: () => ({ json: input[0] }) };
    const $ = (n) => {
      if (!outputs[n]) throw new Error(`Referenced node is unexecuted: ${n}`);
      return { all: () => outputs[n].map((j) => ({ json: j })), first: () => ({ json: outputs[n][0] }) };
    };
    // n8n タスクランナーと同じく、限られたグローバルだけを持つ vm コンテキストで実行する
    // （URL / URLSearchParams / process / require などは存在しない）
    const context = vm.createContext({
      Buffer, setTimeout, setInterval, setImmediate, clearTimeout, clearInterval, clearImmediate, btoa, atob,
      TextDecoder, TextEncoder, console, $input, $,
    });
    const res = await vm.runInContext(`(async () => {\n${node.parameters.jsCode}\n})()`, context, { timeout: 60000 });
    if (!Array.isArray(res)) throw new Error(`${node.name}: Code ノードが配列を返さない`);
    return res.map((r) => JSON.parse(JSON.stringify(r.json))); // n8n はデータを JSON として扱う
  }
  if (t === 'n8n-nodes-base.httpRequest') {
    const out = [];
    for (const it of items) {
      const urlExpr = node.parameters.url;
      const url = /skip_ai/.test(urlExpr) ? (it.skip_ai ? '' : 'https://api.openai.com/v1/chat/completions') : it.url;
      if (!url) { out.push({ error: { message: 'Invalid URL', name: 'NodeOperationError' } }); continue; }
      try {
        const body = node.parameters.jsonBody ? (it.openai_request || {}) : undefined;
        out.push(await env.http(url, it, node, body));
      } catch (e) {
        if (node.onError === 'continueRegularOutput') out.push({ error: { message: e.message } });
        else throw e;
      }
    }
    return out;
  }
  if (t === 'n8n-nodes-base.stickyNote') return [];
  throw new Error(`未対応のノード: ${t}`);
}

module.exports = { MemorySheets, runWorkflow };
