'use strict';
// お得度評価（決定的な計算。AI は数値を「抽出」するだけで、計算・採点はすべてここで行う）
// 詳細は SCORING.md を参照。

const { isNum, round, clamp, daysBetweenYmd, splitList, normalizeForMatch } = require('./util');

const WEIGHTS = { savings: 30, time: 25, availability: 20, safety: 15, freshness: 10 };

// 手順ごとの想定作業時間（分）
const STEP_MINUTES = {
  entry: 3, app_install: 5, account_signup: 10, account_opening: 30, card_application: 20,
  identity_verification: 15, purchase: 10, store_visit: 30, document_submission: 30,
  survey: 10, referral: 10, payment_setting: 10, other: 10,
};
const BASE_MINUTES = 3; // 情報確認

const AUDIENCE_SCORE = {
  all_consumers: 20, nationwide_conditional: 15, existing_members_only: 12, new_customers_only: 11,
  regional: 7, specific_group: 6, business_only: 2, unknown: 8,
};

const AUDIENCE_LABEL = {
  all_consumers: '誰でも', nationwide_conditional: '条件を満たす全国の人', new_customers_only: '新規利用者',
  existing_members_only: '既存会員', regional: '一部地域', specific_group: '特定の対象者',
  business_only: '事業者向け', unknown: '要確認',
};

/** 区分線形補間 */
function interp(x, table) {
  if (!isNum(x) || x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i];
    const [x0, y0] = table[i - 1];
    if (x <= x1) return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }
  return table[table.length - 1][1];
}

const SAVINGS_TABLE = [[0, 0], [100, 4], [300, 8], [500, 11], [1000, 15], [2000, 19], [3000, 21], [5000, 24], [10000, 27], [20000, 29], [30000, 30]];
const TIME_TABLE = [[0, 0], [300, 3], [600, 6], [1000, 9], [2000, 13], [3000, 16], [5000, 19], [10000, 22], [20000, 25]];

function pointRate(reward, settings) {
  if (reward.points_limited_time === true) return settings.point_rate_limited;
  const majors = splitList(settings.major_point_programs).map(normalizeForMatch);
  const prog = normalizeForMatch(reward.point_program || '');
  if (prog && majors.some((m) => m && prog.includes(m))) return settings.point_rate_major;
  return settings.point_rate_minor;
}

/**
 * 1 つの特典を円換算する。
 * 戻り値 { face_yen, value_yen, implied_spend_yen, note } （算出不能なら value_yen=null）
 */
function valueReward(r, spend, settings) {
  let face = null;
  let impliedSpend = null;
  let note = '';
  if (isNum(r.amount_yen)) {
    face = r.amount_yen;
  } else if (isNum(r.rate_percent)) {
    if (isNum(spend) && spend > 0) {
      face = spend * r.rate_percent / 100;
      if (isNum(r.cap_yen)) face = Math.min(face, r.cap_yen);
    } else if (isNum(r.cap_yen)) {
      face = r.cap_yen;
      impliedSpend = r.cap_yen / (r.rate_percent / 100);
      note = `上限まで利用（支出${Math.round(impliedSpend).toLocaleString('en-US')}円）の場合`;
    }
  } else if (isNum(r.cap_yen)) {
    face = r.cap_yen; note = '上限額ベース';
  }
  if (r.kind === 'lottery') {
    return { face_yen: face, value_yen: 0, implied_spend_yen: impliedSpend, note: '抽選のため期待値は0円として計算' };
  }
  if (face === null) return { face_yen: null, value_yen: null, implied_spend_yen: null, note: '金額不明' };
  let rate = 1;
  if (r.kind === 'points') rate = pointRate(r, settings);
  else if (r.kind === 'coupon') rate = settings.coupon_rate;
  else if (r.kind === 'free_item') rate = settings.free_item_rate;
  else if (r.kind === 'other') rate = settings.other_reward_rate;
  return { face_yen: face, value_yen: face * rate, implied_spend_yen: impliedSpend, note, rate };
}

function estimateMinutes(steps) {
  const uniq = Array.from(new Set(steps || []));
  return BASE_MINUTES + uniq.reduce((s, st) => s + (STEP_MINUTES[st] || STEP_MINUTES.other), 0);
}

/**
 * @param {object} d   validateExtraction() 済みデータ
 * @param {object} ctx { settings, today, publishedDate, officialStatus: 'verified'|'partial'|'unverified' }
 */
function evaluate(d, ctx) {
  const s = ctx.settings;
  const flags = [];
  const result = {
    evaluable: false, score: null, rank: '要確認', breakdown: null, scenarios: [], flags,
    net_savings_yen: null, reward_value_yen: null, est_minutes: null, yen_per_hour: null,
  };
  if (!d || !d.is_savings_offer) return result;

  // --- 支出・費用 ---
  const spend = isNum(d.required_spend_yen) ? d.required_spend_yen : null;
  let spendType = d.spend_type;
  if (spendType === 'unknown' && spend > 0) spendType = 'discretionary';
  if (d.required_spend_unverified) flags.push('必要支出の根拠が未確認');

  // --- 特典の円換算 ---
  const valued = (d.rewards || []).map((r) => Object.assign({ kind: r.kind }, valueReward(r, spend, s)));
  const known = valued.filter((v) => isNum(v.value_yen));
  if (known.length === 0) {
    flags.push('特典金額を算出できない');
    return result;
  }
  if (valued.some((v) => v.kind === 'lottery')) flags.push('抽選（当選確率不明のため期待値0円）');
  if (valued.some((v) => v.kind === 'points')) flags.push('ポイント付与（現金換算率を適用）');
  const rewardValue = known.reduce((a, v) => a + v.value_yen, 0);
  const impliedSpend = known.reduce((a, v) => a + (v.implied_spend_yen || 0), 0);
  const effectiveSpend = spend !== null ? spend : (impliedSpend > 0 ? impliedSpend : 0);
  if (impliedSpend > 0 && spend === null && spendType !== 'everyday') spendType = spendType === 'none' || spendType === 'unknown' ? 'discretionary' : spendType;

  const months = isNum(d.recurring_months_min) && d.recurring_months_min > 0 ? d.recurring_months_min : (isNum(d.recurring_cost_monthly_yen) && d.recurring_cost_monthly_yen > 0 ? 1 : 0);
  const recurring = isNum(d.recurring_cost_monthly_yen) ? d.recurring_cost_monthly_yen * months : 0;
  const fees = isNum(d.fees_yen) ? d.fees_yen : 0;

  // --- シナリオ ---
  const base = rewardValue - recurring - fees;
  const scenarios = [];
  const baseLabel = spendType === 'planned' || spendType === 'discretionary' ? 'もともと購入・契約予定の人' : '標準';
  scenarios.push({ name: baseLabel, net_savings_yen: Math.round(base), assumptions: [
    `特典の円換算 ${Math.round(rewardValue)}円`, recurring ? `継続費用 -${Math.round(recurring)}円（最低${months}か月）` : null, fees ? `手数料 -${fees}円` : null,
    ...known.filter((v) => v.note).map((v) => v.note),
  ].filter(Boolean) });
  if ((spendType === 'planned' || spendType === 'discretionary') && effectiveSpend > 0) {
    scenarios.push({ name: 'キャンペーンのために新たに購入する人', net_savings_yen: Math.round(base - effectiveSpend),
      assumptions: [`支出 -${Math.round(effectiveSpend)}円（不要な買い物は節約にならない）`] });
    flags.push('購入・契約が前提');
  }
  if (d.auto_renewal) {
    const monthly = isNum(d.recurring_cost_monthly_yen) ? d.recurring_cost_monthly_yen : null;
    scenarios.push({ name: '解約を忘れた場合（1か月分）', net_savings_yen: monthly !== null ? Math.round(base - monthly) : null,
      assumptions: [monthly !== null ? `月額 -${monthly}円` : '月額不明'] });
    flags.push('自動更新・継続課金あり');
  }
  if (valued.some((v) => v.kind === 'points')) {
    const face = known.reduce((a, v) => a + (v.face_yen || 0), 0);
    scenarios.push({ name: 'ポイントを額面どおり使い切れる人', net_savings_yen: Math.round(face - recurring - fees), assumptions: ['ポイント=1円で換算'] });
  }

  // --- 作業時間 ---
  const minutes = estimateMinutes(d.steps);
  const net = base;
  const yph = net > 0 ? net / (minutes / 60) : 0;

  // --- 採点 ---
  const savingsPts = net > 0 ? interp(net, SAVINGS_TABLE) : 0;
  const timePts = interp(yph, TIME_TABLE);

  let avail = AUDIENCE_SCORE[d.audience] !== undefined ? AUDIENCE_SCORE[d.audience] : AUDIENCE_SCORE.unknown;
  // 地域限定でも、利用者の対象地域に入っていれば「条件付きで使える」扱い
  if (d.audience === 'regional' && ctx.areaDecision === 'in') avail = AUDIENCE_SCORE.nationwide_conditional;
  if (d.limited_quantity) { avail -= 3; flags.push('先着・数量限定'); }
  if (spendType === 'discretionary') avail -= 3;
  else if (spendType === 'planned') avail -= 1;
  avail = clamp(avail, 0, WEIGHTS.availability);

  let safety = WEIGHTS.safety;
  const ded = [];
  if (d.auto_renewal) ded.push(['自動更新', 4]);
  if (recurring > 0) ded.push(['最低利用期間の費用', 2]);
  if ((d.steps || []).includes('account_opening')) ded.push(['口座開設', 2]);
  if ((d.steps || []).includes('card_application')) ded.push(['カード申込（審査・年会費の確認）', 2]);
  if ((d.steps || []).includes('identity_verification')) ded.push(['本人確認', 1]);
  const condCount = (d.key_conditions || []).length;
  if (condCount > 3) ded.push(['条件が多い', Math.min(3, condCount - 3)]);
  if ((d.rewards || []).some((r) => r.points_limited_time)) ded.push(['期間限定ポイント', 1]);
  if (valued.some((v) => v.kind === 'lottery')) ded.push(['抽選', 3]);
  if (fees > 0) ded.push(['手数料', 1]);
  if (spendType === 'discretionary' && effectiveSpend > rewardValue * 5) ded.push(['支出に対して特典が小さい', 3]);
  if (ctx.officialStatus === 'unverified') ded.push(['公式情報未確認', 5]);
  else if (ctx.officialStatus === 'partial') ded.push(['公式情報で一部のみ確認', 2]);
  if (d.confidence === 'low') ded.push(['抽出の確度が低い', 3]);
  else if (d.confidence === 'medium') ded.push(['抽出の確度が中程度', 1]);
  safety = clamp(safety - ded.reduce((a, x) => a + x[1], 0), 0, WEIGHTS.safety);

  let fresh = 0;
  const age = ctx.publishedDate && ctx.today ? daysBetweenYmd(ctx.publishedDate, ctx.today) : null;
  if (age === null) { fresh = 4; flags.push('公開日不明'); }
  else if (age <= 1) fresh = 10; else if (age <= 3) fresh = 8; else if (age <= 7) fresh = 6; else if (age <= 14) fresh = 4; else if (age <= 30) fresh = 2;
  if (d.end_date && ctx.today) {
    const left = daysBetweenYmd(ctx.today, d.end_date);
    if (left !== null && left >= 0 && left <= 2) flags.push('まもなく終了');
  } else if (!d.end_date) flags.push('終了日不明');

  const breakdown = {
    savings: round(savingsPts, 1), time: round(timePts, 1), availability: round(avail, 1),
    safety: round(safety, 1), freshness: round(fresh, 1), deductions: ded.map(([k, v]) => `${k}-${v}`),
  };
  let score = Math.round(savingsPts + timePts + avail + safety + fresh);
  if (ctx.officialStatus === 'unverified' && score > s.rank_cap_unverified) { score = s.rank_cap_unverified; flags.push(`公式未確認のため${s.rank_cap_unverified}点で上限`); }
  if (ctx.officialStatus === 'partial' && score > s.rank_cap_partial) { score = s.rank_cap_partial; flags.push(`公式一部確認のため${s.rank_cap_partial}点で上限`); }
  if (net <= 0) flags.push('実質節約額が0円以下');

  Object.assign(result, {
    evaluable: true, score, rank: rankOf(score), breakdown, scenarios,
    net_savings_yen: Math.round(net), reward_value_yen: Math.round(rewardValue),
    est_minutes: minutes, yen_per_hour: Math.round(yph), spend_type: spendType,
    max_label: known.some((v) => v.implied_spend_yen) ? '最大' : '',
    implied_spend_yen: impliedSpend > 0 ? Math.round(impliedSpend) : null,
  });
  return result;
}

function rankOf(score) {
  if (!isNum(score)) return '要確認';
  if (score >= 90) return 'S';
  if (score >= 75) return 'A';
  if (score >= 60) return 'B';
  return 'C';
}

module.exports = { WEIGHTS, STEP_MINUTES, AUDIENCE_LABEL, interp, valueReward, estimateMinutes, evaluate, rankOf, SAVINGS_TABLE, TIME_TABLE };
