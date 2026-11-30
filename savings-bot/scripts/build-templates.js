'use strict';
// Google スプレッドシート用テンプレートを生成する
// - templates/*.csv           : 各シートの見出し（sources / settings は初期データ入り）
// - templates/setup-sheets.gs : スプレッドシートに貼り付けて実行する Apps Script（シート作成・入力規則・ビュー）
// 列定義は scripts/lib/sheets.js が唯一の定義元。

const fs = require('fs');
const path = require('path');
const { SHEETS } = require('./lib/sheets');
const { DEFAULT_SETTINGS } = require('./lib/settings');
const { ALL_STATUSES } = require('./lib/approval');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'templates');

const SETTING_DESCRIPTIONS = {
  ai_provider: 'AI の提供元（gemini / openai）。Apps Script 版で使用。n8n 版は常に OpenAI',
  gemini_model: 'Gemini のモデル名（無料枠のあるモデルを指定）',
  gemini_price_input_per_1m_usd: 'Gemini 入力単価(USD/100万トークン)。無料枠なら 0',
  gemini_price_output_per_1m_usd: 'Gemini 出力単価(USD/100万トークン)。無料枠なら 0',
  ai_daily_max_items: '1日に AI 評価する最大件数（無料枠の回数制限対策）',
  ai_call_interval_ms: 'AI 呼び出しの間隔（ミリ秒）。無料枠の1分あたり回数制限対策',
  openai_model: 'OpenAI のモデル名。単価を変えたら price_* も更新する',
  openai_max_completion_tokens: '1件あたりの最大出力トークン（推論トークンを含む）',
  openai_reasoning_effort: 'gpt-5 系の推論量（minimal/low/medium/high）。空欄で送信しない',
  max_items_per_run: 'Workflow B が1回で評価する最大件数',
  source_text_max_chars: 'AI に渡す本文の最大文字数（費用に直結）',
  monthly_budget_jpy: 'AI 費用の月次上限（円）。残予算を残り日数で割った額を1日の上限として配分する',
  usd_jpy: '費用換算用の為替レート',
  price_input_per_1m_usd: '入力100万トークンあたりの単価(USD)。OpenAI の最新価格に合わせて更新',
  price_output_per_1m_usd: '出力100万トークンあたりの単価(USD)。OpenAI の最新価格に合わせて更新',
  point_rate_major: '主要ポイント（通常ポイント）の円換算率',
  point_rate_minor: 'その他ポイントの円換算率',
  point_rate_limited: '期間限定ポイントの円換算率',
  coupon_rate: 'クーポン（次回利用が必要）の円換算率',
  free_item_rate: '無料でもらえる物品の円換算率（定価に対して）',
  other_reward_rate: 'その他の特典の円換算率',
  major_point_programs: '主要ポイントとみなす名称（| 区切り）',
  hourly_value_floor_jpy: '参考値: 時間価値の下限（円/時）',
  rank_cap_unverified: '公式未確認の場合の点数上限',
  rank_cap_partial: '公式で一部のみ確認できた場合の点数上限',
  post_max_weighted: 'X の重み付き文字数上限',
  post_hashtags: '投稿末尾のハッシュタグ（空欄で付けない）',
  post_disclaimer: '投稿に入れる注意書き（空欄で付けない）',
  dup_post_window_days: '同一キャンペーンの再投稿を防ぐ日数',
  max_retries: 'エラー時の再評価回数の上限',
  target_areas: '対象地域（| 区切り）。「全国」/ 都道府県名（県全体）/ 都道府県名+市町村名（その市町だけ）。空欄で絞り込まない',
  max_age_days: '情報源で指定がない場合の、取り込む記事の最大経過日数',
  backlog_days: '未評価のままこの日数を過ぎた行は自動で却下（優先度が低く AI 評価されなかったもの）',
  user_agent: 'HTTP 取得時の User-Agent（robots.txt 判定にも使用）',
};

function csvCell(v) {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(header, rows) {
  return [header.map(csvCell).join(',')].concat(rows.map((r) => header.map((h) => csvCell(r[h])).join(','))).join('\n') + '\n';
}

function colLetter(idx) {
  let n = idx + 1, s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function settingsRows() {
  return Object.keys(DEFAULT_SETTINGS).map((key) => ({ key, value: DEFAULT_SETTINGS[key], description: SETTING_DESCRIPTIONS[key] || '' }));
}

function sourcesRows() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sources.json'), 'utf8')).sources;
}

// 承認作業用ビュー（数式シート）
function viewFormulas() {
  const c = (name) => colLetter(SHEETS.items.indexOf(name));
  const cols = ['item_id', 'status', 'rank', 'score', 'campaign_name', 'net_savings_yen', 'est_minutes', 'end_date', 'post_text', 'post_length', 'review_note', 'official_url', 'approved_by'];
  const arr = `{${cols.map((n) => `items!${c(n)}2:${c(n)}`).join(',')}}`;
  return {
    review_queue: {
      header: cols,
      formula: `=IFERROR(SORT(FILTER(${arr}, (items!${c('status')}2:${c('status')}="承認待ち")+(items!${c('status')}2:${c('status')}="要確認")), 4, FALSE), "承認待ち・要確認はありません")`,
    },
    post_queue: {
      header: cols,
      formula: `=IFERROR(FILTER(${arr}, items!${c('status')}2:${c('status')}="承認済み"), "承認済み（投稿待ち）はありません")`,
    },
  };
}

function appsScript() {
  const views = viewFormulas();
  return `/**
 * 節約情報ボット用スプレッドシートの初期設定（自動生成: scripts/build-templates.js）
 * 使い方: 空のスプレッドシート → 拡張機能 → Apps Script に貼り付け → setupSavingsBot を実行
 * 既存のシートがある場合は見出しの不足分だけを追加し、データは削除・上書きしません。
 */
const SHEETS = ${JSON.stringify(SHEETS, null, 2)};
const STATUSES = ${JSON.stringify(ALL_STATUSES)};
const SETTINGS_ROWS = ${JSON.stringify(settingsRows().map((r) => [r.key, r.value, r.description]))};
const SOURCES = ${JSON.stringify(sourcesRows())};
const VIEWS = ${JSON.stringify(views, null, 2)};

function setupSavingsBot() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEETS).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const header = SHEETS[name];
    const lastCol = Math.max(sh.getLastColumn(), 1);
    const current = sh.getRange(1, 1, 1, lastCol).getValues()[0].filter(String);
    if (current.length === 0) {
      sh.getRange(1, 1, 1, header.length).setValues([header]);
    } else {
      const missing = header.filter(function (h) { return current.indexOf(h) < 0; });
      if (missing.length) sh.getRange(1, current.length + 1, 1, missing.length).setValues([missing]);
    }
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, sh.getLastColumn()).setFontWeight('bold').setBackground('#e8f0fe');
  });
  // 初期データ（空のときだけ）
  const settings = ss.getSheetByName('settings');
  if (settings.getLastRow() < 2) settings.getRange(2, 1, SETTINGS_ROWS.length, 3).setValues(SETTINGS_ROWS);
  const sources = ss.getSheetByName('sources');
  if (sources.getLastRow() < 2) {
    const rows = SOURCES.map(function (s) { return SHEETS.sources.map(function (h) { return s[h] === undefined ? '' : s[h]; }); });
    sources.getRange(2, 1, rows.length, SHEETS.sources.length).setValues(rows);
  }
  // ステータスの入力規則
  const items = ss.getSheetByName('items');
  const statusCol = SHEETS.items.indexOf('status') + 1;
  const rule = SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).setAllowInvalid(false).build();
  items.getRange(2, statusCol, items.getMaxRows() - 1, 1).setDataValidation(rule);
  // 承認作業用ビュー
  Object.keys(VIEWS).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, VIEWS[name].header.length).setValues([VIEWS[name].header]).setFontWeight('bold');
    sh.getRange(2, 1).setFormula(VIEWS[name].formula);
    sh.setFrozenRows(1);
  });
  SpreadsheetApp.getUi().alert('セットアップ完了。スプレッドシート ID: ' + ss.getId());
}
`;
}

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const write = (f, s) => { fs.writeFileSync(path.join(OUT, f), s); console.log(`templates/${f}`); };
  write('items.csv', toCsv(SHEETS.items, []));
  write('sources.csv', toCsv(SHEETS.sources, sourcesRows()));
  write('settings.csv', toCsv(SHEETS.settings, settingsRows()));
  for (const s of ['errors', 'run_log', 'cost_log']) write(`${s}.csv`, toCsv(SHEETS[s], []));
  write('setup-sheets.gs', appsScript());
  write('views.json', JSON.stringify(viewFormulas(), null, 2) + '\n');
}

if (require.main === module) main();
module.exports = { toCsv, colLetter, viewFormulas, settingsRows, sourcesRows, appsScript, SETTING_DESCRIPTIONS };
