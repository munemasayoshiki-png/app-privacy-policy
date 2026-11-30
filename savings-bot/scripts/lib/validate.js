'use strict';
// AI 抽出結果の検証（捏造防止）
// - 各数値の根拠 (evidence) が取得本文に実在するか
// - 根拠の引用に該当する数値が含まれるか
// - URL が本文中のリンク一覧または記事 URL に含まれるか
// - 日付の形式と根拠
// 検証に失敗した値は null に置き換え、issues に理由を記録する。

const { normalizeForMatch, isValidYmd, isNum } = require('./util');
const { isHttpUrl, canonicalizeUrl } = require('./url');
const { normalizePref } = require('./region');

const GENRE_ENUM = ['credit_cashless', 'bank_securities', 'points', 'retail_food', 'ecommerce', 'telecom', 'utilities', 'travel', 'subscription', 'free_trial', 'subsidy', 'other'];
const REWARD_KINDS = ['cash', 'discount', 'points', 'cashback', 'free_item', 'lottery', 'coupon', 'other'];
const SPEND_TYPES = ['none', 'everyday', 'planned', 'discretionary', 'unknown'];
const STEP_TYPES = ['entry', 'app_install', 'account_signup', 'account_opening', 'card_application', 'identity_verification', 'purchase', 'store_visit', 'document_submission', 'survey', 'referral', 'payment_setting', 'other'];
const AUDIENCES = ['all_consumers', 'nationwide_conditional', 'new_customers_only', 'existing_members_only', 'regional', 'business_only', 'specific_group', 'unknown'];
const CONFIDENCE = ['high', 'medium', 'low'];

/** テキスト中の数値（カンマ・全角・万/千/億 表記を展開）を列挙 */
function numbersIn(text) {
  const s = String(text || '').normalize('NFKC').replace(/(\d),(?=\d{3})/g, '$1');
  const out = new Set();
  const re = /(\d+(?:\.\d+)?)\s*(億|万|千)?/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    let n = parseFloat(m[1]);
    if (m[2] === '億') n *= 1e8; else if (m[2] === '万') n *= 1e4; else if (m[2] === '千') n *= 1e3;
    out.add(Math.round(n * 100) / 100);
    // 「1万5000円」のような複合表記
    if (m[2] === '万') {
      const rest = s.slice(re.lastIndex).match(/^(\d{1,4})(?!\d)/);
      if (rest) out.add(n + parseInt(rest[1], 10));
    }
  }
  return out;
}

// 根拠は複数箇所の引用を " / " で区切って書ける。すべての断片が本文に存在する必要がある
function splitQuotes(quote) {
  return String(quote || '').split(/\s+\/\s+|\s*[｜…]\s*/).map((x) => x.trim()).filter(Boolean);
}

function quoteInSource(quote, normSource) {
  const parts = splitQuotes(quote);
  if (parts.length === 0) return false;
  return parts.every((part) => {
    const q = normalizeForMatch(part);
    return q.length >= 4 && normSource.includes(q);
  });
}

function numberInQuote(n, quote) {
  if (!isNum(n)) return false;
  const nums = numbersIn(quote);
  const target = Math.round(n * 100) / 100;
  return nums.has(target);
}

/** 日付の根拠（月・日が引用に含まれるか、年が書かれていれば一致するか） */
function dateMatchesQuote(ymd, quote) {
  if (!isValidYmd(ymd) || typeof quote !== 'string') return false;
  const [y, m, d] = ymd.split('-').map(Number);
  const q = quote.normalize('NFKC');
  const md = new RegExp(`(^|\\D)0?${m}\\s*(月|/|\\.)\\s*0?${d}(\\D|$)`);
  const iso = new RegExp(`${y}-0?${m}-0?${d}`);
  if (!md.test(q) && !iso.test(q)) return false;
  const years = [];
  const yre = /(20\d{2})\s*(年|\/|\.|-)/g; let ym;
  while ((ym = yre.exec(q)) !== null) years.push(Number(ym[1]));
  const reiwa = q.match(/令和\s*(\d+|元)\s*年/);
  if (reiwa) years.push(2018 + (reiwa[1] === '元' ? 1 : Number(reiwa[1])));
  if (years.length > 0 && !years.includes(y)) return false;
  return true;
}

function enumOr(v, list, fallback) { return list.includes(v) ? v : fallback; }
function str(v, max) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  return max && Array.from(t).length > max ? Array.from(t).slice(0, max).join('') : t;
}
function numOrNull(v) { return isNum(v) && v >= 0 ? v : null; }

/**
 * @param {object} ai  AI の JSON 出力（スキーマ準拠を期待するが、壊れていても落ちない）
 * @param {object} ctx { sourceText, allowedUrls: string[], articleUrl, today: 'YYYY-MM-DD' }
 * @returns {{ data: object, issues: string[], critical: boolean }}
 */
function validateExtraction(ai, ctx) {
  const issues = [];
  if (!ai || typeof ai !== 'object' || Array.isArray(ai)) {
    return { data: null, issues: ['AI出力がJSONオブジェクトではない'], critical: true };
  }
  const normSource = normalizeForMatch(ctx.sourceText || '');
  const d = {};
  d.is_savings_offer = ai.is_savings_offer === true;
  d.not_offer_reason = str(ai.not_offer_reason, 100);
  d.campaign_name = str(ai.campaign_name, 80);
  d.provider = str(ai.provider, 40);
  d.genre = enumOr(ai.genre, GENRE_ENUM, 'other');
  d.summary = str(ai.summary, 140);
  d.post_hook = str(ai.post_hook, 50);
  d.audience = enumOr(ai.audience, AUDIENCES, 'unknown');
  d.audience_note = str(ai.audience_note, 60);
  d.limited_quantity = ai.limited_quantity === true;
  d.spend_type = enumOr(ai.spend_type, SPEND_TYPES, 'unknown');
  d.auto_renewal = ai.auto_renewal === true;
  d.confidence = enumOr(ai.confidence, CONFIDENCE, 'low');
  d.steps = Array.isArray(ai.steps) ? ai.steps.filter((s) => STEP_TYPES.includes(s)).slice(0, 12) : [];
  d.key_conditions = Array.isArray(ai.key_conditions) ? ai.key_conditions.map((c) => str(c, 60)).filter(Boolean).slice(0, 5) : [];
  d.risks = Array.isArray(ai.risks) ? ai.risks.map((c) => str(c, 60)).filter(Boolean).slice(0, 5) : [];
  d.missing_info = Array.isArray(ai.missing_info) ? ai.missing_info.map((c) => str(c, 60)).filter(Boolean).slice(0, 8) : [];

  if (!d.is_savings_offer) {
    return { data: d, issues, critical: false };
  }
  if (!d.campaign_name) issues.push('キャンペーン名が抽出できない');

  // 報酬（数値は根拠の引用で検証）
  d.rewards = [];
  const rewards = Array.isArray(ai.rewards) ? ai.rewards.slice(0, 6) : [];
  rewards.forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const kind = enumOr(r.kind, REWARD_KINDS, 'other');
    const ev = typeof r.evidence === 'string' ? r.evidence : '';
    if (!quoteInSource(ev, normSource)) {
      issues.push(`特典${i + 1}: 根拠の引用が本文に見つからない`);
      return;
    }
    const out = {
      kind,
      amount_yen: numOrNull(r.amount_yen),
      rate_percent: numOrNull(r.rate_percent),
      cap_yen: numOrNull(r.cap_yen),
      point_program: str(r.point_program, 30),
      points_limited_time: r.points_limited_time === true ? true : r.points_limited_time === false ? false : null,
      lottery_winners: numOrNull(r.lottery_winners),
      evidence: ev.trim().slice(0, 200),
    };
    for (const f of ['amount_yen', 'cap_yen', 'rate_percent', 'lottery_winners']) {
      if (out[f] !== null && !numberInQuote(out[f], ev)) {
        issues.push(`特典${i + 1}: ${f}=${out[f]} が根拠の引用に含まれない`);
        out[f] = null;
      }
    }
    if (out.rate_percent !== null && out.rate_percent > 100) { issues.push(`特典${i + 1}: 還元率が100%超`); out.rate_percent = null; }
    if (out.amount_yen === null && out.rate_percent === null && out.cap_yen === null && kind !== 'lottery') {
      issues.push(`特典${i + 1}: 金額・還元率が確認できない`);
    }
    d.rewards.push(out);
  });
  if (d.rewards.length === 0) issues.push('検証済みの特典がない');

  // 必要支出・継続費用・手数料（根拠つき）
  const checkNum = (valKey, evKey, label) => {
    const v = numOrNull(ai[valKey]);
    if (v === null || v === 0) return v === 0 ? 0 : null;
    const ev = ai[evKey];
    if (typeof ev !== 'string' || !quoteInSource(ev, normSource) || !numberInQuote(v, ev)) {
      issues.push(`${label}=${v} の根拠が本文で確認できない`);
      return null;
    }
    return v;
  };
  d.required_spend_yen = checkNum('required_spend_yen', 'required_spend_evidence', '必要支出');
  d.recurring_cost_monthly_yen = checkNum('recurring_cost_monthly_yen', 'recurring_evidence', '月額費用');
  d.recurring_months_min = numOrNull(ai.recurring_months_min);
  d.fees_yen = checkNum('fees_yen', 'fees_evidence', '手数料');
  if (ai.required_spend_yen > 0 && d.required_spend_yen === null) d.required_spend_unverified = true;

  // 日付
  for (const [key, evKey] of [['start_date', 'start_date_evidence'], ['end_date', 'end_date_evidence']]) {
    const v = ai[key];
    if (v === null || v === undefined || v === '') { d[key] = null; continue; }
    if (!isValidYmd(v)) { issues.push(`${key} の形式が不正: ${v}`); d[key] = null; continue; }
    const ev = ai[evKey];
    if (typeof ev !== 'string' || !quoteInSource(ev, normSource) || !dateMatchesQuote(v, ev)) {
      issues.push(`${key}=${v} の根拠が本文で確認できない`);
      d[key] = null; continue;
    }
    d[key] = v;
  }
  if (d.start_date && d.end_date && d.end_date < d.start_date) { issues.push('終了日が開始日より前'); d.end_date = null; }

  // 公式 URL：本文中リンクまたは記事自身の URL に限定（AI による URL 生成を拒否）
  d.official_url = null;
  if (isHttpUrl(ai.official_url)) {
    const allowed = new Set((ctx.allowedUrls || []).concat([ctx.articleUrl || '']).map(canonicalizeUrl).filter(Boolean));
    if (allowed.has(canonicalizeUrl(ai.official_url))) d.official_url = ai.official_url.trim();
    else issues.push('公式URLが本文のリンクに存在しない（AIの推測URLを破棄）');
  }

  // 対象地域
  const AREA_SCOPES = ['nationwide', 'regional', 'online', 'unknown'];
  d.area_scope = enumOr(ai.area_scope, AREA_SCOPES, 'unknown');
  d.areas = Array.isArray(ai.areas) ? ai.areas.filter((a) => a && typeof a.prefecture === 'string' && normalizePref(a.prefecture))
    .slice(0, 20).map((a) => ({ prefecture: normalizePref(a.prefecture), municipality: str(a.municipality, 20) })) : [];
  if (d.area_scope === 'regional') {
    const ev = ai.area_evidence;
    const names = d.areas.map((a) => (a.municipality || a.prefecture.replace(/[都府県]$/, '')));
    if (d.areas.length === 0 || typeof ev !== 'string' || !quoteInSource(ev, normSource) || !names.some((n) => ev.normalize('NFKC').includes(n))) {
      issues.push('対象地域の根拠が本文で確認できない');
      d.area_scope = 'unknown';
    }
  }

  const critical = d.rewards.length === 0 || !d.campaign_name;
  return { data: d, issues, critical };
}


/**
 * 公式ページ本文で、抽出した主要な事実（特典の数値・終了日）が確認できるか。
 * @returns {{ status: 'verified'|'partial'|'unverified', checked: number, matched: number, detail: string[] }}
 */
function verifyAgainstOfficial(d, officialText) {
  const detail = [];
  if (!d || typeof officialText !== 'string' || officialText.trim().length < 50) {
    return { status: 'unverified', checked: 0, matched: 0, detail: ['公式ページ本文を取得できない'] };
  }
  const nums = numbersIn(officialText);
  let checked = 0, matched = 0;
  for (const r of d.rewards || []) {
    for (const f of ['amount_yen', 'cap_yen', 'rate_percent']) {
      if (!isNum(r[f])) continue;
      checked++;
      if (nums.has(Math.round(r[f] * 100) / 100)) matched++;
      else detail.push(`${f}=${r[f]} が公式ページにない`);
    }
  }
  if (d.end_date) {
    checked++;
    const [, m, dd] = d.end_date.split('-').map(Number);
    const re = new RegExp(`(^|\\D)0?${m}\\s*(月|/|\\.)\\s*0?${dd}(\\D|$)`);
    if (re.test(officialText.normalize('NFKC'))) matched++;
    else detail.push(`終了日${d.end_date}が公式ページにない`);
  }
  if (checked === 0) return { status: 'unverified', checked, matched, detail: ['照合できる事実がない'] };
  const status = matched === checked ? 'verified' : matched > 0 ? 'partial' : 'unverified';
  detail.unshift(`公式ページで${matched}/${checked}項目が一致`);
  return { status, checked, matched, detail };
}

module.exports = {
  validateExtraction, verifyAgainstOfficial, splitQuotes, numbersIn, quoteInSource, numberInQuote, dateMatchesQuote,
  GENRE_ENUM, REWARD_KINDS, SPEND_TYPES, STEP_TYPES, AUDIENCES,
};
