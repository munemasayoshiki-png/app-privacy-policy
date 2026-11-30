'use strict';
// OpenAI API の費用見積もりと月次予算チェック

const { toNum, round } = require('./util');

/** AI 提供元ごとの単価（USD / 100万トークン） */
function prices(settings, provider) {
  const p = provider || settings.ai_provider || 'openai';
  if (p === 'gemini') return { input: settings.gemini_price_input_per_1m_usd, output: settings.gemini_price_output_per_1m_usd };
  return { input: settings.price_input_per_1m_usd, output: settings.price_output_per_1m_usd };
}

function estimateCost(usage, settings, provider) {
  const pt = toNum(usage && usage.prompt_tokens, 0);
  const ct = toNum(usage && usage.completion_tokens, 0);
  const pr = prices(settings, provider);
  const usd = pt / 1e6 * pr.input + ct / 1e6 * pr.output;
  return { prompt_tokens: pt, completion_tokens: ct, cost_usd: round(usd, 6), cost_jpy: round(usd * settings.usd_jpy, 3) };
}

function monthSpentJpy(costRows, month) {
  return round((costRows || []).filter((r) => String(r.month || '') === month)
    .reduce((a, r) => a + toNum(r.cost_jpy, 0), 0), 3);
}

/** 1 件あたりの想定上限費用（max_completion_tokens と入力上限から） */
function worstCaseItemCostJpy(settings, provider) {
  const inTok = settings.source_text_max_chars * 1.2 + 3000; // 日本語は概ね 1 文字 ≒ 1 トークン強
  const outTok = settings.openai_max_completion_tokens;
  const pr = prices(settings, provider);
  return (inTok / 1e6 * pr.input + outTok / 1e6 * pr.output) * settings.usd_jpy;
}

/** 1 件あたりの費用見込み：実績が 5 件以上あれば実績平均の 1.5 倍、なければ最悪値 */
function expectedItemCostJpy(costRows, settings, provider) {
  const vals = (costRows || []).map((r) => toNum(r.cost_jpy, null)).filter((v) => v !== null && v > 0).slice(-50);
  if (vals.length >= 5) return Math.min(worstCaseItemCostJpy(settings, provider), vals.reduce((a, v) => a + v, 0) / vals.length * 1.5);
  return worstCaseItemCostJpy(settings, provider);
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
function budgetAllowance(costRows, month, settings, today, provider) {
  const spent = monthSpentJpy(costRows, month);
  const remaining = settings.monthly_budget_jpy - spent;
  const per = expectedItemCostJpy(costRows, settings, provider);
  // 1日の件数上限（無料枠の回数制限対策）。cost_log は AI 呼び出し 1 回につき 1 行
  const callsToday = today ? (costRows || []).filter((r) => String(r.timestamp || '').slice(0, 10) === today).length : 0;
  const dailyCap = settings.ai_daily_max_items > 0 ? Math.max(0, settings.ai_daily_max_items - callsToday) : Infinity;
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
  const byMoney = per <= 0 ? Infinity : Math.floor(budgetForRun / per);
  const n = budgetForRun <= 0 ? 0 : Math.min(byMoney, dailyCap);
  return {
    spent, spent_today: spentToday, remaining: round(remaining, 3), today_budget_left: round(dailyRemaining, 3),
    per_item_expected_jpy: round(per, 3), calls_today: callsToday, max_items: Math.max(0, Math.min(n, settings.max_items_per_run)),
  };
}

module.exports = { prices, estimateCost, monthSpentJpy, worstCaseItemCostJpy, expectedItemCostJpy, budgetAllowance, daysInMonth };
