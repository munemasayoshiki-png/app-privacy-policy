'use strict';
// X 投稿案の生成（テンプレート + AI の一言要約。数値はすべてプログラム計算値のみ使用）

const { weightedLength, truncateWeighted, extractUrls } = require('./xtext');
const { AUDIENCE_LABEL } = require('./scoring');
const { numbersIn } = require('./validate');
const { isNum, splitList } = require('./util');

// 誇張・煽り表現（投稿に含めない）
const BANNED_WORDS = ['絶対', '必ず', '確実に', '誰でも儲', '今すぐ', '急げ', '激アツ', '神キャンペーン', '神案件', '爆益', '最強', '損する', '知らないと損', '見逃すな', '稼げる', '完全無料', '100%', '史上最大', '驚愕', 'ヤバい', 'やばい', '!!', '！！'];

function containsBanned(text) {
  const t = String(text || '');
  return BANNED_WORDS.find((w) => t.includes(w)) || null;
}

/** AI が作った一言要約の検証：禁止表現なし、事実にない数値を含まない */
function validateHook(hook, allowedNumbers) {
  if (typeof hook !== 'string' || !hook.trim()) return { ok: false, reason: '空' };
  const banned = containsBanned(hook);
  if (banned) return { ok: false, reason: `誇張表現: ${banned}` };
  const allowed = new Set(allowedNumbers.filter(isNum).map((n) => Math.round(n * 100) / 100));
  for (const n of numbersIn(hook)) {
    if (!allowed.has(n)) return { ok: false, reason: `根拠のない数値: ${n}` };
  }
  if (extractUrls(hook).length) return { ok: false, reason: 'URLを含む' };
  return { ok: true, reason: '' };
}

function mdLabel(ymd) {
  if (!ymd) return '';
  const [, m, d] = ymd.split('-').map(Number);
  return `${m}/${d}`;
}

function yenApprox(n) {
  if (!isNum(n)) return '';
  const v = n >= 1000 ? Math.floor(n / 100) * 100 : Math.floor(n / 10) * 10;
  return `約${v.toLocaleString('en-US')}円`;
}

/**
 * 投稿文を作る。必須要素を優先し、上限を超える場合は任意要素から削る。
 * @param {object} p { data, evaluation, url, settings }
 * @returns {{ text, length, dropped: string[], hook_issue }}
 */
function buildPost(p) {
  const { data, evaluation: ev, url, settings } = p;
  const limit = settings.post_max_weighted || 280;
  const allowedNumbers = [];
  (data.rewards || []).forEach((r) => allowedNumbers.push(r.amount_yen, r.rate_percent, r.cap_yen));
  allowedNumbers.push(ev.net_savings_yen, ev.est_minutes, ev.implied_spend_yen);
  const hookCheck = validateHook(data.post_hook, allowedNumbers);
  const hook = hookCheck.ok ? data.post_hook.trim() : '';

  const name = data.provider && data.campaign_name && !data.campaign_name.includes(data.provider)
    ? `${data.provider}「${data.campaign_name}」` : (data.campaign_name || '');
  const savingsLabel = ev.net_savings_yen > 0
    ? `${ev.max_label || ''}${yenApprox(ev.net_savings_yen)}${isNum(ev.implied_spend_yen) ? `（${ev.implied_spend_yen.toLocaleString('en-US')}円利用時）` : ''}` : '0円以下（条件次第）';
  const audience = data.audience_note || AUDIENCE_LABEL[data.audience] || '要確認';
  const conds = (data.key_conditions || []).slice(0, 3);
  const endLabel = data.end_date ? `${mdLabel(data.end_date)}まで` : '終了日は公式で確認';

  // 行の組み立て（optional の小さい順に削る）
  const parts = {
    head: `【お得度${ev.rank}】${name}`,
    hook,
    savings: `実質節約：${savingsLabel}`,
    time: `手間：約${ev.est_minutes}分`,
    target: `対象：${audience}`,
    conds,
    end: `期限：${endLabel}`,
    disclaimer: settings.post_disclaimer || '',
    url: url || '',
    tags: settings.post_hashtags || '',
  };
  const dropped = [];
  const render = () => {
    const lines = [parts.head];
    if (parts.hook) lines.push(parts.hook);
    lines.push(parts.savings, `${parts.time}｜${parts.target}`);
    if (parts.conds.length) lines.push(`条件：${parts.conds.join('／')}`);
    lines.push(parts.end);
    if (parts.disclaimer) lines.push(parts.disclaimer);
    if (parts.url) lines.push(parts.url);
    if (parts.tags) lines.push(parts.tags);
    return lines.join('\n');
  };
  let text = render();
  const steps = [
    () => { if (parts.tags) { parts.tags = ''; dropped.push('ハッシュタグ'); } },
    () => { if (parts.hook) { parts.hook = ''; dropped.push('一言要約'); } },
    () => { if (parts.conds.length > 1) { parts.conds = parts.conds.slice(0, -1); dropped.push('条件の一部'); } },
    () => { if (parts.conds.length > 1) { parts.conds = parts.conds.slice(0, -1); dropped.push('条件の一部'); } },
    () => { if (parts.disclaimer) { parts.disclaimer = ''; dropped.push('注意書き'); } },
    () => { if (parts.conds.length) { parts.conds = parts.conds.map((c) => truncateWeighted(c, 30)); } },
    () => { parts.head = truncateWeighted(parts.head, 60); parts.target = truncateWeighted(parts.target, 30); },
    () => { if (parts.conds.length) { parts.conds = []; dropped.push('条件'); } },
  ];
  for (const step of steps) {
    if (weightedLength(text) <= limit) break;
    step();
    text = render();
  }
  return { text, length: weightedLength(text), within_limit: weightedLength(text) <= limit, dropped, hook_issue: hookCheck.ok ? '' : hookCheck.reason };
}

module.exports = { BANNED_WORDS, containsBanned, validateHook, buildPost, yenApprox };
