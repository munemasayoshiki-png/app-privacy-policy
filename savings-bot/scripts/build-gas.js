'use strict';
// Google Apps Script 版を生成する: apps-script/Code.gs（1 ファイルに全部入り）と appsscript.json
// scripts/lib（テスト済みロジック）+ scripts/nodes（n8n 版と同じ処理）+ scripts/gas/main.js（GAS 用ランタイム）

const fs = require('fs');
const path = require('path');
const { bundleLib, ALL_LIBS } = require('./build-workflows');
const { settingsRows, sourcesRows, viewFormulas } = require('./build-templates');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'apps-script');
const NODE_FILES = ['collect_plan', 'collect_parse', 'analyze_select', 'robots_decide', 'analyze_build_request', 'analyze_evaluate', 'analyze_finalize', 'approval_manage'];

function buildCode() {
  const nodes = NODE_FILES.map((n) => {
    const body = fs.readFileSync(path.join(ROOT, 'scripts', 'nodes', `${n}.js`), 'utf8');
    if (/require\(/.test(body)) throw new Error(`${n}: require は使えない`);
    return `  ${n}: (function () {\n    var module = { exports: {} };\n${body}\n    return module.exports;\n  })()`;
  });
  const setup = {
    settings: settingsRows().map((r) => [r.key, r.value, r.description]),
    sources: sourcesRows(),
    views: viewFormulas(),
  };
  return [
    '// 節約情報ボット（Google Apps Script 版）',
    '// 自動生成ファイル: scripts/build-gas.js（編集は scripts/lib・scripts/nodes・scripts/gas で行い npm run build）',
    '// 使い方は savings-bot/SETUP_APPS_SCRIPT.md を参照。API キーはこのファイルに書かないこと。',
    '',
    bundleLib(ALL_LIBS.concat(['openai'])),
    '',
    `var __NODES = {\n${nodes.join(',\n')}\n};`,
    '',
    `var __SETUP = ${JSON.stringify(setup)};`,
    '',
    fs.readFileSync(path.join(ROOT, 'scripts', 'gas', 'main.js'), 'utf8'),
  ].join('\n');
}

const MANIFEST = {
  timeZone: 'Asia/Tokyo',
  dependencies: {},
  exceptionLogging: 'STACKDRIVER',
  runtimeVersion: 'V8',
};

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const code = buildCode();
  fs.writeFileSync(path.join(OUT, 'Code.gs'), code);
  fs.writeFileSync(path.join(OUT, 'appsscript.json'), JSON.stringify(MANIFEST, null, 2) + '\n');
  console.log(`apps-script/Code.gs: ${(code.length / 1024).toFixed(0)} KB`);
}

if (require.main === module) main();
module.exports = { buildCode, MANIFEST };
