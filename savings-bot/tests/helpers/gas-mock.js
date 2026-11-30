'use strict';
// Google Apps Script のサービスの簡易モック（テスト用）
// - SpreadsheetApp: メモリ上のシート。Google スプレッドシートと同様に、
//   「' で始まらない日付風の文字列」は Date に、「= で始まる文字列」は数式に自動変換する
// - UrlFetchApp: handler(url, options) が返す { code, body, headers } を応答にする
// - PropertiesService / CacheService / LockService / ScriptApp / Utilities
const vm = require('vm');

function makeSheet(name) {
  const data = []; // 2 次元配列（0 始まり）
  const sheet = {
    name, data, frozen: 0, validations: [], formulas: {},
    getLastRow: () => {
      for (let r = data.length - 1; r >= 0; r--) if ((data[r] || []).some((c) => c !== '' && c !== undefined && c !== null)) return r + 1;
      return 0;
    },
    getLastColumn: () => data.reduce((m, row) => {
      let last = 0; (row || []).forEach((c, i) => { if (c !== '' && c !== undefined && c !== null) last = i + 1; }); return Math.max(m, last);
    }, 0),
    getMaxRows: () => Math.max(1000, data.length),
    getRange: (row, col, nr, nc) => makeRange(sheet, row, col, nr || 1, nc || 1),
    getDataRange: () => makeRange(sheet, 1, 1, Math.max(sheet.getLastRow(), 1), Math.max(sheet.getLastColumn(), 1)),
    setFrozenRows: (n) => { sheet.frozen = n; },
  };
  return sheet;
}

function convertInput(v) {
  if (typeof v !== 'string') return v;
  if (v.startsWith("'")) return v.slice(1);
  if (v.startsWith('=')) return { formula: v };
  if (/^[+\-@]/.test(v)) return { formulaError: v };
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(v)) { const d = new Date(v.length === 10 ? `${v}T00:00:00+09:00` : v); return isNaN(d.getTime()) ? v : d; }
  return v;
}

function makeRange(sheet, row, col, nr, nc) {
  const chain = {};
  const r = {
    getValues: () => {
      const out = [];
      for (let i = 0; i < nr; i++) {
        const line = [];
        for (let j = 0; j < nc; j++) {
          const v = ((sheet.data[row - 1 + i] || [])[col - 1 + j]);
          line.push(v === undefined || v === null ? '' : (v && v.formula ? '' : v));
        }
        out.push(line);
      }
      return out;
    },
    setValues: (vals) => {
      if (vals.length !== nr || vals.some((l) => l.length !== nc)) throw new Error(`setValues: 範囲(${nr}x${nc})とデータの大きさが不一致`);
      for (let i = 0; i < nr; i++) {
        while (sheet.data.length < row + i) sheet.data.push([]);
        const line = sheet.data[row - 1 + i];
        for (let j = 0; j < nc; j++) line[col - 1 + j] = convertInput(vals[i][j]);
      }
      return r;
    },
    setFormula: (f) => { sheet.formulas[`${row},${col}`] = f; return r; },
    setDataValidation: (v) => { sheet.validations.push(v); return r; },
    setFontWeight: () => r, setBackground: () => r,
  };
  return Object.assign(chain, r);
}

function createGas(opts) {
  const sheets = {};
  const props = {};
  const cache = {};
  const triggers = [];
  const fetchLog = [];
  const logs = [];
  const ui = {
    alerts: [], promptAnswer: null,
    Button: { OK: 'OK', CANCEL: 'CANCEL' }, ButtonSet: { OK_CANCEL: 'OK_CANCEL' },
    alert: (m) => { ui.alerts.push(m); },
    prompt: () => ({ getSelectedButton: () => (ui.promptAnswer === null ? 'CANCEL' : 'OK'), getResponseText: () => ui.promptAnswer }),
    createMenu: () => { const m = { addItem: () => m, addSeparator: () => m, addToUi: () => { ui.menu = true; } }; return m; },
  };
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => { sheets[n] = makeSheet(n); return sheets[n]; },
    getId: () => 'mock-spreadsheet',
  };
  const env = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      getUi: () => ui,
      newDataValidation: () => { const b = { requireValueInList: (list) => { b.list = list; return b; }, setAllowInvalid: () => b, build: () => ({ list: b.list }) }; return b; },
    },
    UrlFetchApp: {
      fetch: (url, o) => {
        fetchLog.push({ url, options: o || {} });
        const res = opts.http(url, o || {});
        if (res instanceof Error) throw res;
        const body = res.body === undefined ? '' : (typeof res.body === 'string' ? res.body : JSON.stringify(res.body));
        return {
          getResponseCode: () => res.code || 200,
          getHeaders: () => res.headers || {},
          getContentText: (charset) => { if (res.decode) return res.decode(charset); return body; },
          getBlob: () => ({ getBytes: () => Array.from(Buffer.from(res.rawHead || body.slice(0, 2048), 'latin1')).map((b) => (b > 127 ? b - 256 : b)) }),
        };
      },
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = v; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => { triggers.splice(triggers.indexOf(t), 1); },
      newTrigger: (fn) => {
        const spec = { fn };
        const b = { timeBased: () => b, everyHours: (h) => { spec.everyHours = h; return b; }, atHour: (h) => { spec.atHour = h; return b; },
          nearMinute: () => b, everyDays: (d) => { spec.everyDays = d; return b; }, inTimezone: (tz) => { spec.tz = tz; return b; },
          create: () => { const t = { spec, getHandlerFunction: () => fn }; triggers.push(t); return t; } };
        return b;
      },
    },
    Utilities: { sleep: () => {} },
    console: { log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')), warn: () => {} },
  };
  return { env, sheets, props, cache, triggers, fetchLog, ui, logs };
}

/** Code.gs を読み込んだ GAS 環境を作る */
function loadGas(code, opts) {
  const gas = createGas(opts);
  const context = vm.createContext(Object.assign({}, gas.env, { Buffer: undefined }));
  vm.runInContext(code, context, { filename: 'Code.gs' });
  gas.context = context;
  gas.call = (fn, ...args) => context[fn](...args);
  return gas;
}

/** シートの内容を見出し付きオブジェクトで読む（テスト確認用） */
function rowsOf(gas, name) {
  const sh = gas.sheets[name];
  const [header, ...rest] = sh.data;
  return rest.filter((r) => r && r.some((c) => c !== '' && c !== undefined)).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
}

module.exports = { loadGas, rowsOf, convertInput };
