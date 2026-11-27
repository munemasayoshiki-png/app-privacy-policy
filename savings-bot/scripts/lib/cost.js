'use strict';
// OpenAI API の費用見積もりと月次予算チェック

const { toNum, round } = require('./util');

function estimateCost(usage, settings) {
  const pt = toNum(usage && usage.prompt_tokens, 0);
  const ct = toNum(usage && usage.completion_tokens, 0);
  const usd = pt / 1e6 * settings.price_input_per_1m_usd + ct / 1e6 * settings.price_output_per_1m_usd;
  return { prompt_tokens: pt, completion_tokens: ct, cost_usd: round(usd, 6), cost_jpy: round(usd * settings.usd_jpy, 3) };
}

function monthSpentJpy(costRows, month) {
  return round((costRows || []).filter((r) => String(r.month || '') === month)
    .reduce((a, r) => a + toNum(r.cost_jpy, 0), 0), 3);
}

/** 1 件あたりの想定上限費用（max_completion_tokens と入力上限から） */
function worstCaseItemCostJpy(settings) {
  const inTok = settings.source_text_max_chars * 1.2 + 3000; // 日本語は概ね 1 文字 ≒ 1 トークン強
  const outTok = settings.openai_max_completion_tokens;
  return (inTok / 1e6 * settings.price_input_per_1m_usd + outTok / 1e6 * settings.price_output_per_1m_usd) * settings.usd_jpy;
}

/** 1 件あたりの費用見込み：実績が 5 件以上あれば実績平均の 1.5 倍、なければ最悪値 */
function expectedItemCostJpy(costRows, settings) {
  const vals = (costRows || []).map((r) => toNum(r.cost_jpy, null)).filter((v) => v !== null && v > 0).slice(-50);
  if (vals.length >= 5) return Math.min(worstCaseItemCostJpy(settings), vals.reduce((a, v) => a + v, 0) / vals.length * 1.5);
  return worstCaseItemCostJpy(settings);
}

function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * 今回処理できる件数を計算する。
 * 月の残予算を残り日数で割った「今日の予算」で上限をかけ、月初に予算を使い切らないようにする。
 * @param {string} today YYYY-MM-DD（日本時間）
 */
function budgetAllowance(costRows, month, settings, today) {
  const spent = monthSpentJpy(costRows, month);
  const remaining = settings.monthly_budget_jpy - spent;
  const per = expectedItemCostJpy(costRows, settings);
  let dailyRemaining = remaining;
  let spentToday = 0;
  if (today && today.slice(0, 7) === month) {
    const day = Number(today.slice(8, 10));
    const daysLeft = daysInMonth(month) - day + 1;
    spentToday = round((costRows || []).filter((r) => String(r.timestamp || '').slice(0, 10) === today).reduce((a, r) => a + toNum(r.cost_jpy, 0), 0), 3);
    const remainingAtDayStart = remaining + spentToday;
    dailyRemaining = remainingAtDayStart / daysLeft - spentToday;
  }
  const budgetForRun = Math.min(remaining, dailyRemaining);
  const n = budgetForRun <= 0 ? 0 : Math.floor(budgetForRun / Math.max(per, 0.0001));
  return {
    spent, spent_today: spentToday, remaining: round(remaining, 3), today_budget_left: round(dailyRemaining, 3),
    per_item_expected_jpy: round(per, 3), max_items: Math.max(0, Math.min(n, settings.max_items_per_run)),
  };
}

module.exports = { estimateCost, monthSpentJpy, worstCaseItemCostJpy, expectedItemCostJpy, budgetAllowance, daysInMonth };
