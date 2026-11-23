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

/** 今月の残予算から今回処理できる件数を計算 */
function budgetAllowance(costRows, month, settings) {
  const spent = monthSpentJpy(costRows, month);
  const remaining = settings.monthly_budget_jpy - spent;
  const per = worstCaseItemCostJpy(settings);
  const n = remaining <= 0 ? 0 : Math.floor(remaining / Math.max(per, 0.0001));
  return { spent, remaining: round(remaining, 3), per_item_worst_jpy: round(per, 3), max_items: Math.min(n, settings.max_items_per_run) };
}

module.exports = { estimateCost, monthSpentJpy, worstCaseItemCostJpy, budgetAllowance };
