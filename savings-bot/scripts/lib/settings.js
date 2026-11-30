'use strict';
// 設定値の既定値と、settings シート（key / value）からの読み込み

const { toNum, toBool } = require('./util');

const DEFAULT_SETTINGS = {
  // AI
  ai_provider: 'gemini', // gemini（無料枠）/ openai。n8n 版は常に openai
  gemini_model: 'gemini-flash-lite-latest', // 「-latest」は Google が自動で最新版に切り替える別名
  gemini_price_input_per_1m_usd: 0, // 無料枠なら 0。有料枠に切り替えたら公式価格に更新
  gemini_price_output_per_1m_usd: 0,
  ai_daily_max_items: 150, // 1日に AI 評価する最大件数（無料枠の上限に当たった分は次回へ繰り越す）
  ai_call_interval_ms: 4500, // AI 呼び出しの間隔（無料枠の 1 分あたり回数制限対策）
  openai_model: 'gpt-5-mini',
  openai_max_completion_tokens: 6000,
  openai_reasoning_effort: 'low', // gpt-5 系のみ送信。空欄なら送信しない
  max_items_per_run: 10,
  source_text_max_chars: 12000,
  // 費用（モデル単価は利用者が最新の公式価格に更新すること）
  monthly_budget_jpy: 1000,
  usd_jpy: 155,
  price_input_per_1m_usd: 0.25,
  price_output_per_1m_usd: 2.0,
  // ポイントの現金換算率
  point_rate_major: 1.0,
  point_rate_minor: 0.8,
  point_rate_limited: 0.7,
  coupon_rate: 0.8,
  free_item_rate: 0.7,
  other_reward_rate: 0.5,
  major_point_programs: '楽天|dポイント|Ponta|PayPay|Vポイント|WAON|nanaco|Amazon|JRE|マイル|Tポイント|au PAY',
  // 時間・評価
  hourly_value_floor_jpy: 1000,
  rank_cap_unverified: 74,
  rank_cap_partial: 89,
  // 投稿
  post_max_weighted: 280,
  post_hashtags: '#節約 #お得情報',
  post_disclaimer: '※条件は公式で要確認',
  // 承認・運用
  dup_post_window_days: 30,
  max_retries: 3,
  // 対象地域（「|」区切り。空欄なら絞り込まない）。山口県は東部の市町だけ＋県全体のキャンペーン
  target_areas: '全国|広島県|山口県岩国市|山口県和木町|山口県柳井市|山口県周防大島町|山口県上関町|山口県田布施町|山口県平生町|山口県光市|山口県下松市|山口県周南市',
  max_age_days: 21,
  backlog_days: 7,
  user_agent: 'SavingsInfoBot/0.1 (+n8n; respects robots.txt)',
};

const NUMERIC_KEYS = Object.keys(DEFAULT_SETTINGS).filter((k) => typeof DEFAULT_SETTINGS[k] === 'number');
const BOOL_KEYS = Object.keys(DEFAULT_SETTINGS).filter((k) => typeof DEFAULT_SETTINGS[k] === 'boolean');

/** settings シートの行 [{key, value}] を既定値とマージ。不正値は既定値を使い warnings に記録 */
function loadSettings(rows) {
  const out = Object.assign({}, DEFAULT_SETTINGS);
  const warnings = [];
  for (const r of rows || []) {
    if (!r || typeof r.key !== 'string' || !r.key.trim()) continue;
    const key = r.key.trim();
    const raw = r.value;
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    if (NUMERIC_KEYS.includes(key)) {
      const n = toNum(raw);
      if (n === null || n < 0) { warnings.push(`設定 ${key} の値が不正: ${raw}`); continue; }
      out[key] = n;
    } else if (BOOL_KEYS.includes(key)) {
      out[key] = toBool(raw);
    } else {
      out[key] = String(raw).trim();
    }
  }
  return { settings: out, warnings };
}

module.exports = { DEFAULT_SETTINGS, loadSettings };
