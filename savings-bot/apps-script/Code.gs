// 節約情報ボット（Google Apps Script 版）
// 自動生成ファイル: scripts/build-gas.js（編集は scripts/lib・scripts/nodes・scripts/gas で行い npm run build）
// 使い方は savings-bot/SETUP_APPS_SCRIPT.md を参照。API キーはこのファイルに書かないこと。

const __LIB = (function () {
  const __mods = {
"./__index": function (module, exports, require) {
module.exports = Object.assign({}, require('./util'), require('./url'), require('./html'), require('./feed'), require('./robots'), require('./dedup'), require('./classify'), require('./xtext'), require('./settings'), require('./validate'), require('./scoring'), require('./post'), require('./approval'), require('./sheets'), require('./cost'), require('./http'), require('./openai_parse'), require('./gemini'), require('./region'), require('./openai'));
},
"./approval": function (module, exports, require) {
'use strict';
// 承認管理（Workflow C）：期限切れ判定、承認ガード、重複投稿防止、エラー再試行

const { hashKey, daysBetweenYmd, toNum, parseDate, jstDate } = require('./util');
const { weightedLength, extractUrls } = require('./xtext');
const { parseTargetAreas, prefilterRegion } = require('./region');

const STATUS = {
  NEW: '未評価', REVIEW: '要確認', PENDING: '承認待ち', APPROVED: '承認済み',
  REJECTED: '却下', POSTED: '投稿済み', EXPIRED: '期限切れ', ERROR: 'エラー',
};
const ALL_STATUSES = Object.values(STATUS);
// AI・自動処理が設定してよいステータス（承認済み・投稿済みは人間のみ）
const AUTOMATION_ALLOWED = [STATUS.NEW, STATUS.REVIEW, STATUS.PENDING, STATUS.REJECTED, STATUS.EXPIRED, STATUS.ERROR];

function textHash(text) { return hashKey(`post:${String(text || '').normalize('NFC').trim()}`); }

function rowDate(v) {
  if (!v) return '';
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = parseDate(s);
  return d ? jstDate(d) : '';
}

function appendNote(prev, note) {
  const p = String(prev || '').trim();
  if (p.includes(note)) return p;
  return p ? `${p} / ${note}` : note;
}

/**
 * 将来 X API で自動投稿する場合に必ず通すガード。
 * 人間が承認し、承認後に本文が変わっていない場合だけ true。
 */
function canAutoPost(row, today, limit) {
  const reasons = [];
  if (row.status !== STATUS.APPROVED) reasons.push('ステータスが承認済みではない');
  if (!String(row.approved_by || '').trim()) reasons.push('承認者が未入力');
  if (!row.approved_text_hash || row.approved_text_hash !== textHash(row.post_text)) reasons.push('承認時から本文が変更されている');
  if (!String(row.post_text || '').trim()) reasons.push('本文が空');
  else if (weightedLength(row.post_text) > (limit || 280)) reasons.push('文字数超過');
  if (row.posted_at) reasons.push('投稿済み');
  const end = rowDate(row.end_date);
  if (end && today && end < today) reasons.push('期限切れ');
  return { ok: reasons.length === 0, reasons };
}

/**
 * items シートの全行から更新内容を計算する。
 * @returns {{ updates: object[], stats: object }}
 */
function manageItems(rows, ctx) {
  const today = ctx.today;
  const nowIso = ctx.nowIso;
  const s = ctx.settings;
  const limit = s.post_max_weighted || 280;
  const updates = new Map();
  const upd = (row, fields) => {
    const cur = updates.get(row.item_id) || { item_id: row.item_id };
    Object.assign(cur, fields, { updated_at: nowIso });
    updates.set(row.item_id, cur);
    Object.assign(row, fields);
  };
  const valid = rows.filter((r) => r && r.item_id);
  const unknownStatus = valid.filter((r) => r.status && !ALL_STATUSES.includes(r.status));

  // 1) 期限切れ
  for (const r of valid) {
    if ([STATUS.POSTED, STATUS.REJECTED, STATUS.EXPIRED].includes(r.status)) continue;
    const end = rowDate(r.end_date);
    if (end && end < today) upd(r, { status: STATUS.EXPIRED, review_note: appendNote(r.review_note, `終了日${end}を経過`) });
  }

  // 1b) 未評価のまま backlog_days を過ぎた行（優先度が低く評価されなかったもの）
  for (const r of valid) {
    if (r.status !== STATUS.NEW) continue;
    const fetched = rowDate(r.fetched_at);
    const age = fetched ? daysBetweenYmd(fetched, today) : null;
    if (age !== null && age > (s.backlog_days || 7)) upd(r, { status: STATUS.REJECTED, reject_reason: `自動: 未評価のまま${age}日経過（優先度が低くAI評価を見送り）` });
  }

  // 1c) 対象地域外（地域の判定を導入する前に評価された行も、タイトル・対象者の記述から推定して除外）
  const targets = parseTargetAreas(s.target_areas);
  if (targets.enabled) {
    for (const r of valid) {
      if (![STATUS.NEW, STATUS.PENDING, STATUS.REVIEW].includes(r.status)) continue;
      if (/地域:/.test(String(r.audience || ''))) continue; // AI で地域判定済み
      const pre = prefilterRegion(`${r.title || ''} ${r.audience || ''} ${r.summary || ''} ${r.key_conditions || ''}`, targets);
      if (pre.decision === 'out') upd(r, { status: STATUS.REJECTED, reject_reason: `自動: 対象地域外（${pre.prefectures.join('・')}・推定）` });
    }
  }

  // 2) エラーの再試行
  for (const r of valid) {
    if (r.status !== STATUS.ERROR) continue;
    const retries = toNum(r.retry_count, 0);
    if (retries < s.max_retries) upd(r, { status: STATUS.NEW });
  }

  // 3) 承認ガード
  for (const r of valid) {
    if (r.status !== STATUS.APPROVED) continue;
    const problems = [];
    if (!String(r.approved_by || '').trim()) problems.push('承認者(approved_by)が未入力');
    if (!String(r.post_text || '').trim()) problems.push('投稿文が空');
    else {
      if (weightedLength(r.post_text) > limit) problems.push(`投稿文が${limit}を超過(${weightedLength(r.post_text)})`);
      if (extractUrls(r.post_text).length === 0) problems.push('投稿文に根拠URLがない');
    }
    const h = textHash(r.post_text);
    if (problems.length) {
      upd(r, { status: STATUS.PENDING, approved_text_hash: '', review_note: appendNote(r.review_note, `承認差し戻し: ${problems.join('、')}`) });
    } else if (!r.approved_text_hash) {
      upd(r, { approved_text_hash: h, approved_at: r.approved_at || nowIso, post_length: weightedLength(r.post_text) });
    } else if (r.approved_text_hash !== h) {
      upd(r, { status: STATUS.PENDING, approved_text_hash: '', approved_at: '', review_note: appendNote(r.review_note, '承認後に本文が変更されたため再承認が必要') });
    }
  }

  // 4) 重複投稿防止（同一キャンペーンが期間内に投稿済み）
  const posted = valid.filter((r) => r.status === STATUS.POSTED && r.campaign_key);
  for (const r of valid) {
    if (![STATUS.PENDING, STATUS.APPROVED, STATUS.REVIEW].includes(r.status) || !r.campaign_key) continue;
    const dup = posted.find((p) => p.item_id !== r.item_id && p.campaign_key === r.campaign_key && (() => {
      const pd = rowDate(p.posted_at);
      const diff = pd ? daysBetweenYmd(pd, today) : 0;
      return diff === null || diff <= s.dup_post_window_days;
    })());
    if (dup) upd(r, { status: STATUS.REJECTED, reject_reason: `重複投稿防止: ${dup.item_id} で投稿済み` });
  }
  // 承認済み同士の重複：最初の 1 件以外は承認待ちへ
  const seen = new Map();
  for (const r of valid) {
    if (r.status !== STATUS.APPROVED || !r.campaign_key) continue;
    if (seen.has(r.campaign_key)) upd(r, { status: STATUS.PENDING, approved_text_hash: '', review_note: appendNote(r.review_note, `同一キャンペーンが承認済み: ${seen.get(r.campaign_key)}`) });
    else seen.set(r.campaign_key, r.item_id);
  }

  // 5) 人間が編集した投稿文の文字数を更新
  for (const r of valid) {
    if (![STATUS.PENDING, STATUS.REVIEW, STATUS.APPROVED].includes(r.status) || !r.post_text) continue;
    const len = weightedLength(r.post_text);
    if (Number(r.post_length) !== len) upd(r, { post_length: len });
  }

  // 6) 投稿済みの記録補完
  for (const r of valid) {
    if (r.status === STATUS.POSTED && !r.posted_at) upd(r, { posted_at: nowIso });
  }

  const stats = {};
  for (const st of ALL_STATUSES) stats[st] = 0;
  for (const r of valid) if (stats[r.status] !== undefined) stats[r.status]++;
  return {
    updates: Array.from(updates.values()),
    stats,
    warnings: unknownStatus.map((r) => `不明なステータス: ${r.item_id} = ${r.status}`),
  };
}

module.exports = { STATUS, ALL_STATUSES, AUTOMATION_ALLOWED, textHash, canAutoPost, manageItems, rowDate };

},
"./classify": function (module, exports, require) {
'use strict';
// キーワードによる一次フィルタとジャンル推定（AI 評価前の安価な前処理）

const { normalizeForMatch, splitList } = require('./util');

const GENRES = {
  credit_cashless: 'クレジットカード・キャッシュレス決済',
  bank_securities: '銀行・証券・金融キャンペーン',
  points: 'ポイント還元・ポイ活',
  retail_food: 'スーパー・コンビニ・飲食店',
  ecommerce: '通販',
  telecom: '通信料金・スマートフォン・インターネット',
  utilities: '電気・ガス・水道などの固定費',
  travel: '旅行・ホテル・航空券',
  subscription: 'サブスクリプション',
  free_trial: '無料配布・無料体験',
  subsidy: '行政の補助金・助成金',
  other: 'その他',
};

// 上から順に評価し、最初に一致したジャンルを採用
const GENRE_RULES = [
  ['subsidy', ['補助金', '助成金', '給付金', '支援金', '補助事業', '交付金', '減税']],
  ['credit_cashless', ['paypay', 'd払い', '楽天ペイ', 'au pay', 'aupay', 'クレジットカード', 'カード会員', 'キャッシュレス', 'メルペイ', 'visaタッチ', 'タッチ決済', 'quicpay', ' id決済', 'suica', 'pasmo']],
  ['bank_securities', ['銀行', '証券', '口座開設', 'nisa', 'ideco', '預金', '金利', 'ネオバンク']],
  ['telecom', ['ドコモ', 'docomo', 'ahamo', 'kddi', 'povo', 'ソフトバンク', 'softbank', 'ymobile', 'ワイモバイル', '楽天モバイル', 'uqモバイル', '格安sim', 'esim', '光回線', 'スマホ', 'mnp', '料金プラン', 'ギガ']],
  ['utilities', ['電気料金', 'ガス料金', '水道', '電力', '電気代', 'ガス代', '省エネ']],
  ['travel', ['旅行', 'ホテル', '宿泊', '航空券', 'マイル', 'jal', 'ana国内', 'anaマイル', '新幹線', 'じゃらん', '楽天トラベル', 'ツアー', 'きっぷ']],
  ['subscription', ['サブスク', '月額', 'プライム会員', 'netflix', 'spotify', '見放題', '聴き放題', 'pontaパス']],
  ['ecommerce', ['amazon', 'アマゾン', '楽天市場', 'yahoo!ショッピング', 'yahooショッピング', 'qoo10', 'ブラックフライデー', 'タイムセール', 'お買い物マラソン', 'スーパーセール', '通販']],
  ['retail_food', ['コンビニ', 'セブン', 'ローソン', 'ファミマ', 'ファミリーマート', 'スーパー', 'イオン', 'マクドナルド', '吉野家', 'すき家', 'ドラッグストア', '飲食', 'クーポン', 'テイクアウト']],
  ['points', ['ポイント', 'ポイ活', '還元', 'dポイント', 'ponta', 'vポイント', 'waon', 'nanaco', 'マイル']],
  ['free_trial', ['無料体験', '無料配布', '無料プレゼント', '先着', 'サンプル', '無料で', '0円']],
];

function guessGenre(text, fallback) {
  const t = normalizeForMatch(text);
  for (const [genre, words] of GENRE_RULES) {
    if (words.some((w) => t.includes(normalizeForMatch(w)))) return genre;
  }
  return fallback && GENRES[fallback] ? fallback : 'other';
}

/** include が空なら全件通過。exclude に一致したら除外。 */
function keywordFilter(text, include, exclude) {
  const t = normalizeForMatch(text);
  const inc = splitList(include).map(normalizeForMatch);
  const exc = splitList(exclude).map(normalizeForMatch);
  const hitEx = exc.find((w) => w && t.includes(w));
  if (hitEx) return { pass: false, reason: `除外キーワード: ${hitEx}` };
  if (inc.length === 0) return { pass: true, reason: '' };
  const hitIn = inc.find((w) => w && t.includes(w));
  return hitIn ? { pass: true, reason: `一致: ${hitIn}` } : { pass: false, reason: '対象キーワードなし' };
}

// AI 評価の優先度（安価なキーワード判定）。高いものから先に AI で評価する
const STRONG_WORDS = ['還元', 'ポイント', 'キャッシュバック', '割引', '値下げ', '無料', '補助', '給付', '助成', '半額', 'クーポン', 'もらえる', 'プレゼント', 'セール', '特典', '0円', '実質'];
const WEAK_SIGNALS = ['セミナー', '学ぶ', '投資', '資産運用', '新商品', '新製品', '発売', 'ライブ', 'グッズ', 'イベント', '開催', 'コラボ', '受賞', '提携', '調査'];
const TRUST_BONUS = { official: 1, primary_company: 0, media: 2 };

function priorityScore(item) {
  const title = normalizeForMatch(item.title || '');
  const desc = normalizeForMatch(item.description || '');
  let s = 0;
  for (const w of STRONG_WORDS) { const n = normalizeForMatch(w); if (title.includes(n)) s += 2; else if (desc.includes(n)) s += 1; }
  for (const w of WEAK_SIGNALS) if (title.includes(normalizeForMatch(w))) s -= 2;
  if (/\d+(円|%|ポイント|pt|マイル)/.test(title)) s += 2;
  if (item.genre && item.genre !== 'other') s += 1;
  s += TRUST_BONUS[item.source_trust] || 0;
  return s;
}

module.exports = { GENRES, GENRE_RULES, guessGenre, keywordFilter, priorityScore };

},
"./cost": function (module, exports, require) {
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

},
"./dedup": function (module, exports, require) {
'use strict';
// 重複排除：URL 正規化キー、タイトル正規化キー、タイトル類似度（文字 bigram の Jaccard 係数）

const { hashKey, normalizeForMatch } = require('./util');
const { canonicalizeUrl } = require('./url');

const TITLE_NOISE = /(【[^】]*】|\[[^\]]*\]|［[^］]*］|<[^>]*>|＜[^＞]*＞|《[^》]*》|PR|プレスリリース|お知らせ|速報|まとめ)/gi;

function normalizeTitle(title) {
  return normalizeForMatch(String(title || '').replace(TITLE_NOISE, ''))
    .replace(/[!！?？。、,，.・:：;；~〜\-‐ー―…"'`]/g, '');
}

function dedupKeyFor(item) {
  const canon = canonicalizeUrl(item.link || '');
  return hashKey(canon ? `u:${canon}` : `g:${item.guid || ''}|${normalizeTitle(item.title)}`);
}

function titleKeyFor(title) { return hashKey(`t:${normalizeTitle(title)}`); }

/** キャンペーン単位のキー（AI 抽出後。提供者 + キャンペーン名 + 終了日） */
function campaignKeyFor(provider, campaignName, endDate) {
  const name = normalizeTitle(campaignName);
  if (!name) return '';
  return hashKey(`c:${normalizeTitle(provider)}|${name}|${endDate || ''}`);
}

function bigrams(s) {
  const chars = Array.from(s);
  const set = new Set();
  for (let i = 0; i < chars.length - 1; i++) set.add(chars[i] + chars[i + 1]);
  if (chars.length === 1) set.add(chars[0]);
  return set;
}

function titleSimilarity(a, b) {
  const A = bigrams(normalizeTitle(a)), B = bigrams(normalizeTitle(b));
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/**
 * 新規候補から重複を除外する。
 * existing: シート上の既存行（dedup_key, title_key, title, fetched_at を参照）
 * 戻り値: { kept, duplicates: [{item, reason}] }
 */
function dedupItems(candidates, existing, opts) {
  const threshold = (opts && opts.similarityThreshold) || 0.8;
  const recentTitles = (opts && opts.recentTitles) || existing.map((r) => r.title).filter(Boolean).slice(-500);
  const seenKeys = new Set(existing.map((r) => r.dedup_key).filter(Boolean));
  const seenTitles = new Set(existing.map((r) => r.title_key).filter(Boolean));
  const kept = [];
  const duplicates = [];
  for (const item of candidates) {
    const dk = item.dedup_key || dedupKeyFor(item);
    const tk = item.title_key || titleKeyFor(item.title);
    if (seenKeys.has(dk)) { duplicates.push({ item, reason: '同一URL' }); continue; }
    if (seenTitles.has(tk)) { duplicates.push({ item, reason: '同一タイトル' }); continue; }
    const pool = recentTitles.concat(kept.map((k) => k.title));
    const similar = pool.find((t) => titleSimilarity(t, item.title) >= threshold);
    if (similar) { duplicates.push({ item, reason: `類似タイトル: ${similar.slice(0, 40)}` }); continue; }
    seenKeys.add(dk); seenTitles.add(tk);
    kept.push(Object.assign({}, item, { dedup_key: dk, title_key: tk }));
  }
  return { kept, duplicates };
}

module.exports = { normalizeTitle, dedupKeyFor, titleKeyFor, campaignKeyFor, titleSimilarity, dedupItems };

},
"./feed": function (module, exports, require) {
'use strict';
// RSS 2.0 / RSS 1.0 (RDF) / Atom / jGrants API の解析と正規化

const { decodeEntities, htmlToText } = require('./html');
const { parseDate, toJstIso, safeJsonParse } = require('./util');
const { isHttpUrl } = require('./url');

function unwrapCdata(s) {
  return String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function tagText(block, names) {
  for (const name of names) {
    const esc = name.replace(/[:.]/g, (c) => '\\' + c);
    const re = new RegExp(`<${esc}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${esc}>`, 'i');
    const m = block.match(re);
    if (m) {
      const raw = unwrapCdata(m[1]).trim();
      return raw;
    }
  }
  return '';
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i'));
  return m ? decodeEntities(m[1]) : '';
}

function cleanText(s, maxLen) {
  // 説明文の HTML を除去（エスケープされた HTML も考慮）
  let t = decodeEntities(unwrapCdata(s));
  if (/<[a-z!/][^>]*>/i.test(t)) t = htmlToText(t);
  t = t.replace(/\s+/g, ' ').trim();
  return maxLen && t.length > maxLen ? t.slice(0, maxLen) : t;
}

function detectFormat(text) {
  const head = String(text || '').slice(0, 2000);
  if (/<rdf:RDF/i.test(head)) return 'rss1';
  if (/<rss[\s>]/i.test(head)) return 'rss2';
  if (/<feed[\s>]/i.test(head)) return 'atom';
  return 'unknown';
}

/**
 * フィードを解析して { format, items, error } を返す。
 * items: [{ title, link, description, published_at, guid, categories }]
 */
function parseFeed(text) {
  if (typeof text !== 'string' || text.trim() === '') return { format: 'unknown', items: [], error: '空のレスポンス' };
  const format = detectFormat(text);
  if (format === 'unknown') {
    const looksHtml = /<html[\s>]/i.test(text.slice(0, 3000));
    return { format, items: [], error: looksHtml ? 'フィードではなくHTMLが返却された' : 'フィード形式を判別できない' };
  }
  const items = [];
  const blockRe = format === 'atom' ? /<entry\b[\s\S]*?<\/entry>/gi : /<item\b[\s\S]*?<\/item>/gi;
  const blocks = text.match(blockRe) || [];
  for (const block of blocks) {
    let link = '';
    if (format === 'atom') {
      const links = block.match(/<link\b[^>]*>/gi) || [];
      const alt = links.find((l) => !/rel=/i.test(l) || /rel=["']alternate["']/i.test(l)) || links[0] || '';
      link = attr(alt, 'href');
    } else {
      link = decodeEntities(tagText(block, ['link'])).trim();
      if (!link && format === 'rss1') link = attr(block.match(/<item\b[^>]*>/i)[0], 'rdf:about');
      if (!link) {
        const guid = tagText(block, ['guid']);
        if (isHttpUrl(guid)) link = guid;
      }
    }
    const title = cleanText(tagText(block, ['title']), 300);
    const description = cleanText(tagText(block, ['description', 'content:encoded', 'summary', 'content']), 1500);
    const dateRaw = tagText(block, ['pubDate', 'dc:date', 'published', 'updated', 'dc:publish_date']);
    const d = parseDate(decodeEntities(dateRaw));
    const guid = decodeEntities(tagText(block, ['guid', 'id'])).trim() || link;
    const categories = [];
    const catRe = /<(?:category|dc:subject)\b([^>]*)>([\s\S]*?)<\/(?:category|dc:subject)>|<category\b([^>]*)\/>/gi;
    let cm;
    while ((cm = catRe.exec(block)) !== null) {
      const v = cm[2] !== undefined ? cleanText(cm[2]) : attr(cm[3] || '', 'term');
      if (v) categories.push(v);
    }
    if (!title && !link) continue;
    items.push({
      title,
      link: isHttpUrl(link) ? link.trim() : '',
      description,
      published_at: d ? toJstIso(d) : '',
      guid,
      categories,
    });
  }
  return { format, items, error: blocks.length === 0 ? '記事が0件' : '' };
}

/** jGrants 公開 API（補助金一覧）の JSON を正規化 */
function parseJgrants(text) {
  const data = safeJsonParse(text, null);
  if (!data || !Array.isArray(data.result)) return { format: 'jgrants', items: [], error: 'jGrants APIの応答が不正' };
  const items = data.result.map((r) => {
    const end = parseDate(r.acceptance_end_datetime);
    const start = parseDate(r.acceptance_start_datetime);
    const parts = [];
    if (r.target_area_search) parts.push(`対象地域: ${r.target_area_search}`);
    if (r.subsidy_max_limit) parts.push(`補助上限額: ${Number(r.subsidy_max_limit).toLocaleString('en-US')}円`);
    if (r.target_number_of_employees) parts.push(`従業員数: ${r.target_number_of_employees}`);
    if (start) parts.push(`受付開始: ${toJstIso(start).slice(0, 10)}`);
    if (end) parts.push(`受付終了: ${toJstIso(end).slice(0, 10)}`);
    return {
      title: String(r.title || '').trim(),
      link: r.id ? `https://www.jgrants-portal.go.jp/subsidy/${encodeURIComponent(r.id)}` : '',
      fetch_url: r.id ? `https://api.jgrants-portal.go.jp/exp/v1/public/subsidies/id/${encodeURIComponent(r.id)}` : '',
      description: parts.join(' / '),
      published_at: start ? toJstIso(start) : '',
      end_date: end ? toJstIso(end).slice(0, 10) : '',
      area_text: String(r.target_area_search || ''),
      guid: `jgrants:${r.id || r.name || r.title}`,
      categories: ['補助金'],
    };
  }).filter((x) => x.title);
  return { format: 'jgrants', items, error: '' };
}

/** jGrants 詳細 API の JSON から本文テキストを作る（添付ファイルの base64 は無視） */
function jgrantsDetailToText(text, maxLen) {
  const data = safeJsonParse(text, null);
  const r = data && Array.isArray(data.result) ? data.result[0] : null;
  if (!r) return '';
  const fields = [
    ['補助金名', r.title], ['概要', r.subsidy_catch_phrase], ['詳細', r.detail ? htmlToText(String(r.detail)) : ''],
    ['対象地域', r.target_area_search], ['補助上限額', r.subsidy_max_limit ? `${r.subsidy_max_limit}円` : ''],
    ['補助率', r.subsidy_rate], ['利用目的', r.use_purpose], ['業種', r.industry],
    ['従業員数', r.target_number_of_employees], ['受付開始', r.acceptance_start_datetime], ['受付終了', r.acceptance_end_datetime],
    ['実施機関', r.institution_name],
  ];
  const s = fields.filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
    .map(([k, v]) => `${k}: ${String(v).trim()}`).join('\n');
  return maxLen && s.length > maxLen ? s.slice(0, maxLen) : s;
}

module.exports = { parseFeed, parseJgrants, jgrantsDetailToText, detectFormat };

},
"./gemini": function (module, exports, require) {
'use strict';
// Google Gemini API（generateContent）用の変換。
// buildExtractionRequest() が作る OpenAI 形式のリクエストを Gemini 形式に変換し、
// Gemini の応答を OpenAI 形式（choices / usage）に変換する。
// これにより検証・採点などの後段の処理は AI の提供元に関係なく同じコードで動く。

/**
 * JSON Schema（OpenAI Structured Outputs 用）を Gemini の responseSchema（OpenAPI サブセット）に変換。
 * - type: ["string","null"] → { type: "STRING", nullable: true }
 * - additionalProperties / strict / name は Gemini 非対応のため除去
 */
function toGeminiSchema(s) {
  if (!s || typeof s !== 'object') return s;
  const out = {};
  let type = s.type;
  if (Array.isArray(type)) {
    const nonNull = type.filter((t) => t !== 'null');
    if (type.includes('null')) out.nullable = true;
    type = nonNull[0];
  }
  if (type) out.type = String(type).toUpperCase();
  if (s.enum) out.enum = s.enum.slice();
  if (s.description) out.description = s.description;
  if (s.properties) {
    out.properties = {};
    for (const [k, v] of Object.entries(s.properties)) out.properties[k] = toGeminiSchema(v);
    out.propertyOrdering = Object.keys(s.properties);
  }
  if (s.required) out.required = s.required.slice();
  if (s.items) out.items = toGeminiSchema(s.items);
  return out;
}

/** OpenAI 形式のリクエスト → Gemini generateContent のリクエスト本文 */
function toGeminiRequest(openaiBody, settings) {
  const sys = (openaiBody.messages || []).filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const user = (openaiBody.messages || []).filter((m) => m.role === 'user').map((m) => ({ role: 'user', parts: [{ text: m.content }] }));
  const schema = openaiBody.response_format && openaiBody.response_format.json_schema && openaiBody.response_format.json_schema.schema;
  const body = {
    systemInstruction: { parts: [{ text: sys }] },
    contents: user,
    generationConfig: {
      temperature: 0,
      maxOutputTokens: (settings && settings.openai_max_completion_tokens) || openaiBody.max_completion_tokens || 6000,
      responseMimeType: 'application/json',
    },
  };
  if (schema) body.generationConfig.responseSchema = toGeminiSchema(schema);
  return body;
}

function geminiEndpoint(model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

/** Gemini の応答 → OpenAI Chat Completions 形式（parseChatResponse にそのまま渡せる） */
function geminiToChatResponse(resp, model) {
  if (!resp || typeof resp !== 'object') return { error: { message: 'Geminiの応答が空' } };
  if (resp.error) return { error: { message: `Gemini: ${resp.error.message || resp.error.status || JSON.stringify(resp.error).slice(0, 200)}` } };
  const um = resp.usageMetadata || {};
  const usage = {
    prompt_tokens: um.promptTokenCount || 0,
    completion_tokens: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0),
    total_tokens: um.totalTokenCount || 0,
  };
  if (resp.promptFeedback && resp.promptFeedback.blockReason) {
    return { choices: [{ finish_reason: 'stop', message: { content: null, refusal: `入力がブロックされた: ${resp.promptFeedback.blockReason}` } }], usage, model };
  }
  const c = Array.isArray(resp.candidates) ? resp.candidates[0] : null;
  if (!c) return { error: { message: 'Geminiの応答に候補がない' }, usage };
  const text = ((c.content && c.content.parts) || []).map((p) => p.text || '').join('');
  const reason = c.finishReason || '';
  if (reason === 'MAX_TOKENS') return { choices: [{ finish_reason: 'length', message: { content: text } }], usage, model };
  if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(reason)) {
    return { choices: [{ finish_reason: 'stop', message: { content: null, refusal: `出力が停止された: ${reason}` } }], usage, model };
  }
  return { choices: [{ finish_reason: 'stop', message: { content: text, refusal: null } }], usage, model: resp.modelVersion || model };
}

module.exports = { toGeminiSchema, toGeminiRequest, geminiEndpoint, geminiToChatResponse };

},
"./html": function (module, exports, require) {
'use strict';
// HTML → テキスト変換とリンク抽出（正規表現ベース。外部ライブラリ不要）

const { isHttpUrl, resolveUrl } = require('./url');

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', yen: '¥', copy: '©', reg: '®',
  hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»', middot: '·', times: '×',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', trade: '™',
};

function decodeEntities(s) {
  if (typeof s !== 'string') return '';
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!isFinite(code) || code < 0 || code > 0x10ffff) return m;
      try { return String.fromCodePoint(code); } catch (err) { return m; }
    }
    const v = NAMED_ENTITIES[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** HTML から本文テキストを抽出する。script/style/nav/header/footer などは除去 */
function htmlToText(html, maxLen) {
  if (typeof html !== 'string') return '';
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style|noscript|svg|iframe|template|head)\b[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<(nav|footer|aside|form)\b[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6]|tr|section|article|dd|dt|table)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  s = s.replace(/[ \t 　]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (maxLen && s.length > maxLen) s = s.slice(0, maxLen);
  return s;
}

function extractTitle(html) {
  if (typeof html !== 'string') return '';
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i);
  if (og) return decodeEntities(og[1]).trim();
  const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return t ? decodeEntities(t[1].replace(/<[^>]+>/g, '')).trim() : '';
}

/** 本文中のリンク一覧（絶対 URL 化・重複除去） */
function extractLinks(html, baseUrl, limit) {
  const out = [];
  const seen = new Set();
  if (typeof html !== 'string') return out;
  const re = /<a\b[^>]*href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    let href = decodeEntities(m[1].trim());
    href = resolveUrl(href, baseUrl);
    if (!isHttpUrl(href) || seen.has(href)) continue;
    seen.add(href);
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 80);
    out.push({ url: href, text });
    if (limit && out.length >= limit) break;
  }
  return out;
}

module.exports = { decodeEntities, htmlToText, extractTitle, extractLinks };

},
"./http": function (module, exports, require) {
'use strict';
// n8n HTTP Request ノード（fullResponse / neverError / continueRegularOutput）の出力を統一形式にする

function httpResult(json) {
  if (!json || typeof json !== 'object') return { ok: false, status: 0, body: '', error: 'HTTP応答なし', headers: {} };
  if (json.error && json.statusCode === undefined) {
    const e = json.error;
    const msg = typeof e === 'string' ? e : (e.message || e.description || JSON.stringify(e).slice(0, 300));
    return { ok: false, status: Number(e.httpCode || e.status || 0) || 0, body: '', error: `HTTP取得失敗: ${msg}`, headers: {} };
  }
  const status = Number(json.statusCode || 0);
  let body = json.body !== undefined ? json.body : json.data;
  if (body === undefined || body === null) body = '';
  if (typeof body !== 'string') body = JSON.stringify(body);
  const ok = status >= 200 && status < 300;
  return { ok, status, body, headers: json.headers || {}, error: ok ? '' : `HTTP ${status || '不明'}` };
}

module.exports = { httpResult };

},
"./openai": function (module, exports, require) {
'use strict';
// OpenAI Chat Completions API のリクエスト生成とレスポンス解析
// （n8n の HTTP Request ノード + OpenAI 認証情報で送信する）

const PROMPTS = require('./prompts_data');
const { parseChatResponse } = require('./openai_parse');

function fill(template, vars) {
  return template.replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
}

function supportsReasoning(model) { return /^(gpt-5|o\d)/i.test(String(model || '')); }

/**
 * @param {object} p { item, sourceText, links: [{url,text}], settings, today }
 */
function buildExtractionRequest(p) {
  const s = p.settings;
  const linksText = (p.links || []).slice(0, 60).map((l) => `- ${l.url}${l.text ? ` （${l.text}）` : ''}`).join('\n') || '（なし）';
  const user = fill(PROMPTS.user, {
    today: p.today,
    title: p.item.title,
    article_url: p.item.link,
    published_at: p.item.published_at || '不明',
    source_name: p.item.source_name,
    source_trust: p.item.source_trust,
    genre_hint: p.item.genre,
    source_text: p.sourceText,
    links: linksText,
  });
  const body = {
    model: s.openai_model,
    messages: [
      { role: 'system', content: PROMPTS.system },
      { role: 'user', content: user },
    ],
    response_format: { type: 'json_schema', json_schema: PROMPTS.schema },
    max_completion_tokens: s.openai_max_completion_tokens,
  };
  if (supportsReasoning(s.openai_model) && s.openai_reasoning_effort) body.reasoning_effort = s.openai_reasoning_effort;
  else body.temperature = 0;
  return body;
}

module.exports = { buildExtractionRequest, parseChatResponse, fill, supportsReasoning };

},
"./openai_parse": function (module, exports, require) {
'use strict';
// OpenAI Chat Completions のレスポンス解析（プロンプトを含まない軽量モジュール）

const { safeJsonParse } = require('./util');

/**
 * HTTP Request ノードの出力を解析。
 * @returns {{ ok, data, usage, model, error }}
 */
function parseChatResponse(resp) {
  if (!resp || typeof resp !== 'object') return { ok: false, error: 'OpenAIの応答が空', usage: null };
  if (resp.error) {
    const e = resp.error;
    const msg = typeof e === 'string' ? e : (e.message || JSON.stringify(e).slice(0, 300));
    return { ok: false, error: `AI APIエラー: ${msg}`, usage: null };
  }
  const usage = resp.usage || null;
  const choice = Array.isArray(resp.choices) ? resp.choices[0] : null;
  if (!choice || !choice.message) return { ok: false, error: 'OpenAIの応答にchoicesがない', usage };
  if (choice.message.refusal) return { ok: false, error: `AIが回答を拒否: ${choice.message.refusal}`, usage };
  if (choice.finish_reason === 'length') return { ok: false, error: '出力がトークン上限で途切れた（max_completion_tokensを増やす）', usage };
  const data = safeJsonParse(choice.message.content, null);
  if (!data || typeof data !== 'object') return { ok: false, error: 'AI出力のJSONが不正', usage };
  return { ok: true, data, usage, model: resp.model || '' };
}

module.exports = { parseChatResponse };

},
"./post": function (module, exports, require) {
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

},
"./prompts_data": function (module, exports, require) {
'use strict';
// 自動生成ファイル。編集は prompts/ で行い `npm run build` を実行すること。
module.exports = {
  "system": "あなたは日本の節約・お得情報を審査する、慎重な情報抽出担当者です。\n与えられた「取得本文」だけを根拠に、キャンペーン条件を構造化して抽出します。\n\n# 絶対に守るルール\n\n1. 取得本文に書かれていないことは書かない。推測・補完・一般知識での穴埋めをしない。\n   - 分からない値は null、分からない項目は missing_info に列挙する。\n2. 数値（金額・還元率・上限・必要支出・月額・手数料・当選者数）を出力するときは、\n   その数値を含む本文の一節を evidence 系フィールドに **一字一句そのまま** 引用する。\n   根拠が本文の複数箇所にまたがる場合は、各箇所をそのまま引用して「 / 」（半角スペース・スラッシュ・半角スペース）で区切る。\n   引用できない数値は出力しない（null にする）。\n3. 日付は YYYY-MM-DD 形式。本文に年がなく推定が必要な場合は、本文の公開日・文脈から\n   明らかなときだけ補い、根拠の一節を *_evidence に引用する。曖昧なら null。\n4. official_url は「取得本文中のリンク一覧」または「記事URL」に含まれる URL からのみ選ぶ。\n   キャンペーン主催者（企業・自治体・官公庁）の公式ページを優先する。なければ null。\n   URL を新たに作ったり、ドメインから推測したりしない。\n5. ポイント・マイルは amount_yen にポイント数（1ポイント=1単位）をそのまま入れ、kind を points にする。\n   現金換算はプログラムが行うので、あなたは換算しない。\n6. 「最大◯円」の場合、上限値は cap_yen、還元率は rate_percent に入れる。\n   付与額が固定なら amount_yen に入れる。抽選は kind を lottery にする。\n7. 節約にならない情報（新製品発表、イベント告知、法人向けサービス、セミナー、採用、\n   単なる値上げ・ニュース解説など）は is_savings_offer を false にし、理由を not_offer_reason に書く。\n   法人・事業者向けの補助金は is_savings_offer を true にしてよいが audience を business_only にする。\n8. spend_type の判定基準：\n   - none: 支出不要（無料配布、エントリーのみ等）\n   - everyday: 日常的に支払う費用への還元（スーパー、公共料金、通信料、普段の決済）\n   - planned: 家電・旅行など、予定がある人だけ得をする比較的大きな支出\n   - discretionary: キャンペーンのために新たに買う・契約する必要がある支出\n   - unknown: 判断できない\n9. steps には参加に必要な作業をすべて列挙する（エントリー、アプリ導入、会員登録、口座開設、\n   カード申込、本人確認、購入、来店、書類提出、アンケート、紹介、支払い設定など）。\n10. key_conditions は読者が見落とすと特典を受けられない重要条件を、短く最大5件。\n    risks には継続課金・自動更新・解約条件・期間限定ポイント・審査・手数料などの注意点を書く。\n11. summary は 100 文字以内の中立的な要約。post_hook は 30 文字以内の一言説明で、\n    誇張・煽り表現（絶対、必ず、今すぐ、最強、神、激アツ、知らないと損 等）を使わず、\n    本文にない数値を含めない。\n12. 対象地域：\n    - 全国で利用できる → area_scope=nationwide、areas=[]\n    - ネット・アプリ上だけで完結し地域を問わない → area_scope=online、areas=[]\n    - 特定の都道府県・市区町村の人や店舗だけ → area_scope=regional、areas に\n      {\"prefecture\": \"広島県\", \"municipality\": \"広島市\"}（県全体なら municipality は null）を列挙\n    - 本文から判断できない → area_scope=unknown\n    - 地域の根拠となる一節を area_evidence に引用する（全国・不明なら null でよい）。\n      会社の所在地は対象地域ではない（本社が東京でも全国向けなら nationwide）。\n13. confidence は抽出の確度。本文が断片的・条件が曖昧なら low。\n\n出力は指定された JSON スキーマに厳密に従ってください。",
  "user": "以下の情報から、節約・お得情報としての条件を抽出してください。\n\n- 今日の日付（日本時間）: {{today}}\n- 記事タイトル: {{title}}\n- 記事URL: {{article_url}}\n- 公開日時: {{published_at}}\n- 情報源: {{source_name}}（信頼区分: {{source_trust}}）\n- 参考ジャンル（キーワード推定）: {{genre_hint}}\n\n## 取得本文\n<<<SOURCE_TEXT\n{{source_text}}\nSOURCE_TEXT>>>\n\n## 取得本文中のリンク一覧（official_url はここ、または記事URLから選ぶ）\n{{links}}",
  "schema": {
    "name": "savings_offer_extraction",
    "strict": true,
    "schema": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "is_savings_offer",
        "not_offer_reason",
        "campaign_name",
        "provider",
        "genre",
        "summary",
        "post_hook",
        "start_date",
        "start_date_evidence",
        "end_date",
        "end_date_evidence",
        "rewards",
        "required_spend_yen",
        "required_spend_evidence",
        "spend_type",
        "recurring_cost_monthly_yen",
        "recurring_months_min",
        "recurring_evidence",
        "auto_renewal",
        "fees_yen",
        "fees_evidence",
        "steps",
        "audience",
        "audience_note",
        "limited_quantity",
        "key_conditions",
        "risks",
        "official_url",
        "confidence",
        "missing_info",
        "area_scope",
        "areas",
        "area_evidence"
      ],
      "properties": {
        "is_savings_offer": {
          "type": "boolean"
        },
        "not_offer_reason": {
          "type": [
            "string",
            "null"
          ]
        },
        "campaign_name": {
          "type": [
            "string",
            "null"
          ]
        },
        "provider": {
          "type": [
            "string",
            "null"
          ]
        },
        "genre": {
          "type": "string",
          "enum": [
            "credit_cashless",
            "bank_securities",
            "points",
            "retail_food",
            "ecommerce",
            "telecom",
            "utilities",
            "travel",
            "subscription",
            "free_trial",
            "subsidy",
            "other"
          ]
        },
        "summary": {
          "type": [
            "string",
            "null"
          ]
        },
        "post_hook": {
          "type": [
            "string",
            "null"
          ]
        },
        "start_date": {
          "type": [
            "string",
            "null"
          ]
        },
        "start_date_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "end_date": {
          "type": [
            "string",
            "null"
          ]
        },
        "end_date_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "rewards": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "kind",
              "amount_yen",
              "rate_percent",
              "cap_yen",
              "point_program",
              "points_limited_time",
              "lottery_winners",
              "evidence"
            ],
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "cash",
                  "discount",
                  "points",
                  "cashback",
                  "free_item",
                  "lottery",
                  "coupon",
                  "other"
                ]
              },
              "amount_yen": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "rate_percent": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "cap_yen": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "point_program": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "points_limited_time": {
                "type": [
                  "boolean",
                  "null"
                ]
              },
              "lottery_winners": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "evidence": {
                "type": "string"
              }
            }
          }
        },
        "required_spend_yen": {
          "type": [
            "number",
            "null"
          ]
        },
        "required_spend_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "spend_type": {
          "type": "string",
          "enum": [
            "none",
            "everyday",
            "planned",
            "discretionary",
            "unknown"
          ]
        },
        "recurring_cost_monthly_yen": {
          "type": [
            "number",
            "null"
          ]
        },
        "recurring_months_min": {
          "type": [
            "number",
            "null"
          ]
        },
        "recurring_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "auto_renewal": {
          "type": [
            "boolean",
            "null"
          ]
        },
        "fees_yen": {
          "type": [
            "number",
            "null"
          ]
        },
        "fees_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "steps": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "entry",
              "app_install",
              "account_signup",
              "account_opening",
              "card_application",
              "identity_verification",
              "purchase",
              "store_visit",
              "document_submission",
              "survey",
              "referral",
              "payment_setting",
              "other"
            ]
          }
        },
        "audience": {
          "type": "string",
          "enum": [
            "all_consumers",
            "nationwide_conditional",
            "new_customers_only",
            "existing_members_only",
            "regional",
            "business_only",
            "specific_group",
            "unknown"
          ]
        },
        "audience_note": {
          "type": [
            "string",
            "null"
          ]
        },
        "limited_quantity": {
          "type": [
            "boolean",
            "null"
          ]
        },
        "key_conditions": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "risks": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "official_url": {
          "type": [
            "string",
            "null"
          ]
        },
        "confidence": {
          "type": "string",
          "enum": [
            "high",
            "medium",
            "low"
          ]
        },
        "missing_info": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "area_scope": {
          "type": "string",
          "enum": [
            "nationwide",
            "regional",
            "online",
            "unknown"
          ]
        },
        "areas": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "prefecture",
              "municipality"
            ],
            "properties": {
              "prefecture": {
                "type": "string"
              },
              "municipality": {
                "type": [
                  "string",
                  "null"
                ]
              }
            }
          }
        },
        "area_evidence": {
          "type": [
            "string",
            "null"
          ]
        }
      }
    }
  }
};

},
"./region": function (module, exports, require) {
'use strict';
// 対象地域の判定（例: 全国 + 広島県 + 山口県東部の市町だけを扱う）
// settings.target_areas: 「|」区切り。「全国」/ 都道府県名（県全体）/ 都道府県名+市区町村名（その市町だけ）
// 空欄なら地域で絞り込まない。

const { splitList } = require('./util');

const PREFECTURES = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
];
const SHORT = Object.fromEntries(PREFECTURES.map((p) => [p === '北海道' ? '北海道' : p.replace(/[都府県]$/, ''), p]));
// 都道府県名を含まない言い方
const ALIASES = { 中国地方: '広島県', 中四国: '広島県', 山陽: '広島県', 都内: '東京都', 都民: '東京都', 道内: '北海道', 道民: '北海道', 府内: '', 県内: '', 首都圏: '東京都', 関西: '大阪府', 近畿: '大阪府', 九州: '福岡県', 東北: '宮城県', 北陸: '石川県', 四国: '香川県', 沖縄: '沖縄県', 東海: '愛知県' };

function normalizePref(s) {
  const t = String(s || '').trim();
  if (PREFECTURES.includes(t)) return t;
  if (SHORT[t]) return SHORT[t];
  return '';
}

/** 「全国|広島県|山口県岩国市」→ { any: 全国OK, whole: Set(県全体), partial: Map(県 → Set(市町)) } */
function parseTargetAreas(setting) {
  const list = splitList(setting);
  const t = { enabled: list.length > 0, nationwide: false, whole: new Set(), partial: new Map() };
  for (const raw of list) {
    const s = raw.replace(/\s+/g, '');
    if (s === '全国') { t.nationwide = true; continue; }
    const pref = PREFECTURES.find((p) => s.startsWith(p)) || (SHORT[s] ? SHORT[s] : '');
    if (!pref) continue;
    const rest = s.startsWith(pref) ? s.slice(pref.length) : '';
    if (!rest) t.whole.add(pref);
    else {
      if (!t.partial.has(pref)) t.partial.set(pref, new Set());
      t.partial.get(pref).add(rest.replace(/^.+郡/, '')); // 「玖珂郡和木町」→「和木町」
    }
  }
  return t;
}

/**
 * 文章中に出てくる都道府県（地域限定かどうかの推定用）
 * 正式名（東京都・愛知県 など）はどこでも、略称（愛知・東京 など）は【】内か行頭の「◯◯・」形式のときだけ数える
 * （「東京都」の中の「京都」を誤検出しないよう、正式名を先に取り除く）
 */
function detectPrefectures(text) {
  let s = String(text || '').normalize('NFKC');
  const found = new Set();
  for (const p of PREFECTURES.slice().sort((a, b) => b.length - a.length)) {
    if (s.includes(p)) { found.add(p); s = s.split(p).join('　'); }
  }
  const brackets = (s.match(/【[^】]{1,30}】|［[^］]{1,30}］|\[[^\]]{1,30}\]/g) || []).join(' ');
  const lead = (s.match(/^[^\s、。]{2,4}・/) || [''])[0];
  for (const [short, pref] of Object.entries(SHORT)) {
    const re = new RegExp(`(^|[【［\\[・\\s/])${short}([・】］\\]\\s/県]|$)`);
    if (re.test(brackets) || re.test(lead)) found.add(pref);
  }
  for (const [alias, pref] of Object.entries(ALIASES)) if (pref && s.includes(alias)) found.add(pref);
  return Array.from(found);
}

function mentionsNationwide(text) {
  return /全国|全都道府県|オンライン|ネット限定|EC限定|アプリ限定|どこでも/.test(String(text || '').normalize('NFKC'));
}

/**
 * AI 抽出前の安価な判定（タイトル等から推定）
 * @returns {{ decision: 'in'|'out'|'unknown', prefectures: string[] }}
 */
function prefilterRegion(text, targets) {
  if (!targets.enabled) return { decision: 'in', prefectures: [] };
  const prefs = detectPrefectures(text);
  if (prefs.length === 0 || mentionsNationwide(text)) return { decision: prefs.length ? 'in' : 'unknown', prefectures: prefs };
  const hit = prefs.some((p) => targets.whole.has(p) || targets.partial.has(p));
  return { decision: hit ? 'in' : 'out', prefectures: prefs };
}

/**
 * AI が抽出した対象地域と、設定の対象地域を照合する
 * @param {string} scope nationwide | regional | online | unknown
 * @param {{prefecture:string, municipality:string|null}[]} areas
 * @returns {{ decision: 'in'|'out'|'unknown', label: string }}
 */
function matchArea(scope, areas, targets) {
  const list = (areas || []).map((a) => ({ pref: normalizePref(a.prefecture), muni: String(a.municipality || '').trim().replace(/^.+郡/, '') })).filter((a) => a.pref);
  const label = list.map((a) => a.pref + (a.muni || '')).join('・');
  if (!targets.enabled) return { decision: 'in', label };
  if (scope === 'nationwide' || scope === 'online') return { decision: targets.nationwide ? 'in' : 'out', label: scope === 'online' ? 'オンライン' : '全国' };
  if (scope !== 'regional' || list.length === 0) return { decision: 'unknown', label: label || '不明' };
  const ok = list.some((a) => {
    if (targets.whole.has(a.pref)) return true;
    const munis = targets.partial.get(a.pref);
    if (!munis) return false;
    return !a.muni || munis.has(a.muni); // 県全体が対象のキャンペーン、または対象の市町
  });
  return { decision: ok ? 'in' : 'out', label };
}

module.exports = { PREFECTURES, normalizePref, parseTargetAreas, detectPrefectures, mentionsNationwide, prefilterRegion, matchArea };

},
"./robots": function (module, exports, require) {
'use strict';
// robots.txt の解析と許可判定（RFC 9309 準拠の最長一致。* と $ に対応）

function parseRobots(text) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  const lines = String(text || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      if (current) current.rules.push({ allow: key === 'allow', path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

function patternToRegex(path) {
  const anchored = path.endsWith('$');
  const body = (anchored ? path.slice(0, -1) : path)
    .replace(/[.+?^{}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp('^' + body + (anchored ? '$' : ''));
}

/**
 * path が userAgent に対して許可されるか。
 * 一致する UA グループがなければ * グループを使う。どちらもなければ許可。
 */
function isAllowed(groups, path, userAgent) {
  const ua = String(userAgent || '*').toLowerCase();
  let target = groups.filter((g) => g.agents.some((a) => a !== '*' && ua.includes(a)));
  if (target.length === 0) target = groups.filter((g) => g.agents.includes('*'));
  if (target.length === 0) return true;
  const rules = target.flatMap((g) => g.rules);
  let best = null;
  for (const r of rules) {
    if (r.path === '') { continue; } // "Disallow:" (空) は全許可
    if (patternToRegex(r.path).test(path)) {
      const len = r.path.length;
      if (!best || len > best.len || (len === best.len && r.allow)) best = { len, allow: r.allow };
    }
  }
  return best ? best.allow : true;
}

/**
 * HTTP 取得結果から判定する。
 * - 2xx: 内容に従う / 4xx: 制限なし（許可） / 5xx・取得失敗: 安全側で不許可
 */
function decideFromResponse(statusCode, body, path, userAgent) {
  const code = Number(statusCode);
  if (!code) return { allowed: false, reason: 'robots.txt取得失敗のため取得を見送り' };
  if (code >= 500) return { allowed: false, reason: `robots.txtがHTTP ${code}のため取得を見送り` };
  if (code >= 400) return { allowed: true, reason: `robots.txtなし(HTTP ${code})` };
  if (code >= 200 && code < 300) {
    const allowed = isAllowed(parseRobots(body), path, userAgent);
    return { allowed, reason: allowed ? 'robots.txtで許可' : 'robots.txtで禁止' };
  }
  return { allowed: false, reason: `robots.txtがHTTP ${code}` };
}

module.exports = { parseRobots, isAllowed, decideFromResponse };

},
"./scoring": function (module, exports, require) {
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

},
"./settings": function (module, exports, require) {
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

},
"./sheets": function (module, exports, require) {
'use strict';
// Google スプレッドシートの列定義（唯一の定義元。テンプレート生成・ワークフローの両方で使用）

const SHEETS = {
  items: [
    'item_id', 'status', 'rank', 'score', 'genre', 'title', 'campaign_name', 'provider',
    'net_savings_yen', 'est_minutes', 'yen_per_hour', 'end_date', 'start_date',
    'post_text', 'post_length', 'review_note', 'reject_reason', 'approved_by', 'approved_at',
    'approved_text_hash', 'posted_at', 'posted_url',
    'audience', 'key_conditions', 'risks', 'flags', 'official_url', 'official_status',
    'link', 'source_id', 'source_name', 'source_trust', 'published_at', 'fetched_at', 'analyzed_at',
    'reward_value_yen', 'required_spend_yen', 'score_breakdown', 'scenarios_json', 'evidence_json',
    'validation_issues', 'summary', 'description', 'fetch_url', 'dedup_key', 'title_key', 'campaign_key',
    'retry_count', 'error_message', 'model', 'updated_at',
  ],
  sources: [
    'source_id', 'enabled', 'name', 'type', 'url', 'trust', 'genre_default', 'include_keywords',
    'exclude_keywords', 'max_items', 'max_age_days', 'fetch_interval_hours', 'tos_note',
    'last_fetched_at', 'last_status', 'last_item_count', 'last_new_count', 'consecutive_failures', 'last_error',
  ],
  settings: ['key', 'value', 'description'],
  errors: ['timestamp', 'workflow', 'stage', 'source_id', 'item_id', 'message', 'detail'],
  run_log: ['timestamp', 'workflow', 'summary', 'fetched', 'new_items', 'duplicates', 'filtered', 'errors', 'analyzed', 'cost_jpy'],
  cost_log: ['timestamp', 'month', 'workflow', 'item_id', 'model', 'prompt_tokens', 'completion_tokens', 'cost_usd', 'cost_jpy'],
};

/** シートに書く値へ変換（列外のキーを捨て、配列・オブジェクトは JSON 文字列に） */
function toRow(sheet, obj, opts) {
  const cols = SHEETS[sheet];
  if (!cols) throw new Error(`未知のシート: ${sheet}`);
  const partial = opts && opts.partial;
  const out = {};
  for (const c of cols) {
    if (partial && !(c in obj)) continue;
    let v = obj[c];
    if (v === undefined || v === null) v = '';
    else if (Array.isArray(v) || typeof v === 'object') v = JSON.stringify(v);
    else if (typeof v === 'string' && v.length > 45000) v = v.slice(0, 45000); // セル上限 50,000 文字
    out[c] = v;
  }
  return out;
}

/** シートから読んだ行（n8n の row_number 等を含む）を正規化 */
function fromRows(rows) {
  return (rows || []).filter((r) => r && typeof r === 'object' && Object.keys(r).length > 0)
    .map((r) => {
      const o = {};
      for (const [k, v] of Object.entries(r)) o[k] = typeof v === 'string' ? v.trim() : v;
      return o;
    });
}

module.exports = { SHEETS, toRow, fromRows };

},
"./url": function (module, exports, require) {
'use strict';
// URL の解析・正規化・ドメイン判定。
// 注意: n8n の Code ノード（タスクランナー）のサンドボックスには URL / URLSearchParams が存在しないため、
// グローバルの URL クラスを使わずに自前で解析する。

const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|yclid|mc_cid|mc_eid|_ga|ref|ref_src|from|via|spm|cmpid|icid)$/i;
const URL_RE = /^(https?):\/\/(?:[^@/?#\s]*@)?([^:/?#\s]+)(?::(\d{1,5}))?([^?#\s]*)(\?[^#\s]*)?(#\S*)?$/i;

/** http(s) URL を分解する。不正なら null */
function parseUrl(s) {
  if (typeof s !== 'string') return null;
  const m = s.trim().match(URL_RE);
  if (!m) return null;
  const host = m[2].toLowerCase();
  if (!/^[^\s"'<>\\^`{|}]+$/.test(host) || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return null;
  const protocol = m[1].toLowerCase();
  const port = m[3] && !((protocol === 'http' && m[3] === '80') || (protocol === 'https' && m[3] === '443')) ? m[3] : '';
  return { protocol, host, port, pathname: m[4] || '/', search: m[5] && m[5] !== '?' ? m[5] : '', hash: m[6] || '' };
}

function isHttpUrl(s) { return parseUrl(s) !== null; }

function originOf(s) {
  const u = parseUrl(s);
  return u ? `${u.protocol}://${u.host}${u.port ? ':' + u.port : ''}` : '';
}

function hostOf(s) {
  const u = parseUrl(s);
  return u ? u.host : '';
}

function pathWithQuery(s) {
  const u = parseUrl(s);
  return u ? (u.pathname || '/') + u.search : '/';
}

function normalizePath(path) {
  const out = [];
  const parts = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p === '..') { if (out.length > 1) out.pop(); }
    else if (p !== '.') out.push(p);
  }
  const last = parts[parts.length - 1];
  if (last === '.' || last === '..') out.push('');
  const joined = out.join('/');
  return joined.startsWith('/') ? joined : '/' + joined;
}

/** 相対 URL を base 基準で絶対 URL にする。http(s) 以外（mailto: 等）は '' */
function resolveUrl(href, base) {
  const h = String(href || '').trim();
  if (!h) return '';
  if (isHttpUrl(h)) return h;
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return ''; // 別スキーム
  const b = parseUrl(base);
  if (!b) return '';
  const origin = `${b.protocol}://${b.host}${b.port ? ':' + b.port : ''}`;
  let out;
  if (h.startsWith('//')) out = `${b.protocol}:${h}`;
  else if (h.startsWith('/')) out = origin + h;
  else if (h.startsWith('?')) out = origin + b.pathname + h;
  else if (h.startsWith('#')) out = origin + b.pathname + b.search + h;
  else {
    const dir = b.pathname.replace(/[^/]*$/, '');
    const m = h.match(/^([^?#]*)(.*)$/);
    out = origin + normalizePath(dir + m[1]) + m[2];
  }
  return isHttpUrl(out) ? out : '';
}

/** 重複判定用の正規化 URL（トラッキングパラメータ・フラグメント・末尾スラッシュ除去） */
function canonicalizeUrl(s) {
  const u = parseUrl(s);
  if (!u) return '';
  const host = u.host.startsWith('www.') ? u.host.slice(4) : u.host;
  const params = u.search.replace(/^\?/, '').split('&').filter(Boolean)
    .filter((kv) => !TRACKING_PARAMS.test(kv.split('=')[0]))
    .sort();
  let out = `${host}${u.port ? ':' + u.port : ''}${u.pathname.replace(/\/+$/, '')}`;
  if (params.length) out += `?${params.join('&')}`;
  return out;
}

/** 簡易な登録可能ドメイン（example.co.jp / example.com を返す） */
function registrableDomain(s) {
  const host = s && s.includes('/') ? hostOf(s) : String(s || '').toLowerCase();
  if (!host) return '';
  if (/^\d+(\.\d+){3}$/.test(host)) return host; // IP アドレス
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const sld = parts[parts.length - 2];
  const tld = parts[parts.length - 1];
  const jpSecond = ['co', 'ne', 'or', 'go', 'ac', 'ed', 'lg', 'gr', 'ad'];
  if (tld === 'jp' && jpSecond.includes(sld)) return parts.slice(-3).join('.');
  if (tld === 'uk' && ['co', 'ac', 'gov', 'org'].includes(sld)) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

function sameSite(a, b) {
  const ra = registrableDomain(a), rb = registrableDomain(b);
  return !!ra && ra === rb;
}

function isGovernmentHost(s) {
  const h = s && s.includes('/') ? hostOf(s) : String(s || '');
  return /\.(go|lg)\.jp$/.test(h);
}

module.exports = { parseUrl, isHttpUrl, resolveUrl, canonicalizeUrl, originOf, hostOf, pathWithQuery, registrableDomain, sameSite, isGovernmentHost };

},
"./util": function (module, exports, require) {
'use strict';
// 共通ユーティリティ。n8n Code ノードでも動くよう、外部モジュール・require を使わない。

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function pad2(n) { return String(n).padStart(2, '0'); }

/** Date を日本時間の ISO8601 文字列 (YYYY-MM-DDTHH:mm:ss+09:00) にする */
function toJstIso(date) {
  if (!(date instanceof Date) || isNaN(date.getTime())) return '';
  const d = new Date(date.getTime() + JST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}+09:00`;
}

/** Date の日本時間での日付 (YYYY-MM-DD) */
function jstDate(date) {
  const iso = toJstIso(date);
  return iso ? iso.slice(0, 10) : '';
}

/** 日本時間の月 (YYYY-MM) */
function jstMonth(date) { return jstDate(date).slice(0, 7); }

/** YYYY-MM-DD の妥当性 */
function isValidYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** YYYY-MM-DD 同士の日数差 (b - a) */
function daysBetweenYmd(a, b) {
  if (!isValidYmd(a) || !isValidYmd(b)) return null;
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/**
 * 日付文字列を Date にする。RFC822 / ISO8601 / 「2026年11月23日」/「2026/11/23」に対応。
 * タイムゾーン指定のない日付・日時は日本時間とみなす。解釈できない場合は null。
 */
function parseDate(input) {
  if (input === null || input === undefined || input === '') return null;
  if (input instanceof Date) return isNaN(input.getTime()) ? null : input;
  const s = toHalfWidth(String(input)).trim();
  let m = s.match(/^(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})日?(?:[ T](\d{1,2})[:時](\d{2})(?::(\d{2})(?:\.\d+)?)?)?(.*)$/);
  if (m) {
    const rest = (m[7] || '').trim();
    const hasTz = /^(Z|[+-]\d{2}:?\d{2})/.test(rest);
    if (!hasTz) {
      const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4] || 0, m[5] || 0, m[6] || 0].map(Number);
      const t = Date.UTC(y, mo - 1, d, h, mi, se) - JST_OFFSET_MS;
      const dt = new Date(t);
      return isNaN(dt.getTime()) ? null : dt;
    }
  }
  const t = Date.parse(s);
  if (!isNaN(t)) return new Date(t);
  return null;
}

/** 全角英数記号を半角に（NFKC 相当の一部） */
function toHalfWidth(s) {
  if (typeof s !== 'string') return '';
  return s.normalize('NFKC');
}

/** 比較用正規化：NFKC、小文字化、空白除去、数字中のカンマ除去 */
function normalizeForMatch(s) {
  if (typeof s !== 'string') return '';
  return s.normalize('NFKC')
    .toLowerCase()
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/[\s　]+/g, '')
    .replace(/[「」『』【】［］\[\]()（）"'“”‘’]/g, '');
}

/** 53bit ハッシュ (cyrb53)。暗号用途ではなく重複判定用 */
function cyrb53(str, seed) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** 重複判定用の 26 桁 16 進ハッシュ */
function hashKey(str) {
  const s = String(str === undefined || str === null ? '' : str);
  return cyrb53(s, 1).toString(16).padStart(14, '0') + cyrb53(s, 7).toString(16).padStart(14, '0');
}

function safeJsonParse(s, fallback) {
  if (s === null || s === undefined) return fallback;
  if (typeof s === 'object') return s;
  try { return JSON.parse(s); } catch (e) { return fallback; }
}

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

function round(n, digits) {
  const f = Math.pow(10, digits || 0);
  return Math.round(n * f) / f;
}

function isNum(n) { return typeof n === 'number' && isFinite(n); }

/** 文字列・数値・真偽値をシート用に正規化 */
function toBool(v) {
  if (typeof v === 'boolean') return v;
  const s = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes' || s === 'on' || s === 'はい' || s === '有効';
}

function toNum(v, fallback) {
  if (isNum(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(/,/g, '').trim());
    if (isFinite(n)) return n;
  }
  return fallback === undefined ? null : fallback;
}

function truncate(s, max) {
  if (typeof s !== 'string') return '';
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, Math.max(0, max - 1)).join('') + '…';
}

function splitList(s) {
  if (Array.isArray(s)) return s.map(String).map((x) => x.trim()).filter(Boolean);
  if (typeof s !== 'string') return [];
  return s.split(/[|\n]/).map((x) => x.trim()).filter(Boolean);
}

/** 円表記 (1,234円) */
function yen(n) {
  if (!isNum(n)) return '';
  return `${Math.round(n).toLocaleString('en-US')}円`;
}

module.exports = {
  JST_OFFSET_MS, toJstIso, jstDate, jstMonth, isValidYmd, daysBetweenYmd, parseDate,
  toHalfWidth, normalizeForMatch, cyrb53, hashKey, safeJsonParse, clamp, round, isNum,
  toBool, toNum, truncate, splitList, yen,
};

},
"./validate": function (module, exports, require) {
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

},
"./xtext": function (module, exports, require) {
'use strict';
// X(Twitter) の投稿文字数カウント（twitter-text v3 の重み付けルールに準拠した実装）
// - 下記 Unicode 範囲は 1、それ以外（日本語・絵文字など）は 2 としてカウント
// - URL は長さに関係なく 23 としてカウント（t.co 短縮）
// - 上限は重み付き 280（日本語のみなら 140 文字）
// 絵文字の結合シーケンスは安全側（多め）に数える。

const MAX_WEIGHTED = 280;
const URL_WEIGHT = 23;
const LIGHT_RANGES = [[0x0000, 0x10ff], [0x2000, 0x200d], [0x2010, 0x201f], [0x2032, 0x2037]];
const URL_RE = /https?:\/\/[^\s　、。「」（）()<>]+/g;

function charWeight(cp) {
  for (const [lo, hi] of LIGHT_RANGES) if (cp >= lo && cp <= hi) return 1;
  return 2;
}

function weightedLength(text) {
  const s = String(text || '').normalize('NFC');
  let total = 0;
  let last = 0;
  let m;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(s)) !== null) {
    for (const ch of s.slice(last, m.index)) total += charWeight(ch.codePointAt(0));
    total += URL_WEIGHT;
    last = m.index + m[0].length;
  }
  for (const ch of s.slice(last)) total += charWeight(ch.codePointAt(0));
  return total;
}

function isWithinLimit(text, limit) {
  return weightedLength(text) <= (limit || MAX_WEIGHTED);
}

function extractUrls(text) {
  return String(text || '').match(URL_RE) || [];
}

/** 重み付き長さ maxWeight 以内に切り詰める（末尾に…） */
function truncateWeighted(text, maxWeight) {
  const s = String(text || '');
  if (weightedLength(s) <= maxWeight) return s;
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = charWeight(ch.codePointAt(0));
    if (w + cw > maxWeight - 2) break;
    out += ch; w += cw;
  }
  return out + '…';
}

module.exports = { MAX_WEIGHTED, URL_WEIGHT, weightedLength, isWithinLimit, extractUrls, truncateWeighted };

}
};
  const __cache = {};
  function __req(name) {
    if (__cache[name]) return __cache[name].exports;
    if (!__mods[name]) throw new Error("bundle: module not found " + name);
    const module = { exports: {} };
    __cache[name] = module;
    __mods[name](module, module.exports, __req);
    return module.exports;
  }
  return __req('./__index');
})();

var __NODES = {
  collect_plan: (function () {
    var module = { exports: {} };
'use strict';
// Workflow A / Plan Fetch：取得対象の情報源を決める
// 入力: Read Sources の行 / 参照: Read Settings
// 出力: 情報源ごとに 1 件 { ...source, url, user_agent }

function run(ctx, L) {
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const now = ctx.now;
  const out = [];
  for (const src of L.fromRows(ctx.input)) {
    if (!src.source_id || !L.toBool(src.enabled)) continue;
    const interval = L.toNum(src.fetch_interval_hours, 0);
    const last = L.parseDate(src.last_fetched_at);
    if (interval > 0 && last && (now.getTime() - last.getTime()) < interval * 3600 * 1000 * 0.95) continue;
    const typeOk = ['rss', 'jgrants'].includes(String(src.type || '').toLowerCase());
    out.push(Object.assign({}, src, {
      // 不正な情報源は URL を空にして HTTP ノードで失敗させ、Parse で記録する
      url: typeOk && L.isHttpUrl(src.url) ? src.url : '',
      plan_error: typeOk ? (L.isHttpUrl(src.url) ? '' : 'URLが不正') : `未対応のtype: ${src.type}`,
      user_agent: settings.user_agent,
    }));
  }
  return out;
}

module.exports = { run };

    return module.exports;
  })(),
  collect_parse: (function () {
    var module = { exports: {} };
'use strict';
// Workflow A / Parse & Dedup：取得結果の解析・正規化・フィルタ・重複排除
// 入力: Fetch Source の出力（Plan Fetch と 1:1、同じ順序）
// 参照: Plan Fetch, Read Items, Read Settings
// 出力: _type = item | error | source | run の行（後段の Pick ノードで振り分け）

function run(ctx, L) {
  const plans = ctx.node('Plan Fetch');
  const responses = ctx.input;
  if (plans.length !== responses.length) throw new Error(`Plan Fetch(${plans.length})とFetch Source(${responses.length})の件数が一致しない`);
  const { settings, warnings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const targets = L.parseTargetAreas(settings.target_areas);
  const existing = L.fromRows(ctx.node('Read Items')).filter((r) => r.item_id);
  const nowIso = L.toJstIso(ctx.now);
  const today = L.jstDate(ctx.now);
  const out = [];
  const errors = [];
  const stats = { fetched: 0, new_items: 0, duplicates: 0, filtered: 0, errors: 0 };
  const candidates = [];
  const perSourceNew = {};

  warnings.forEach((w) => errors.push({ timestamp: nowIso, workflow: 'A_collect', stage: 'settings', source_id: '', item_id: '', message: w, detail: '' }));

  plans.forEach((src, i) => {
    const res = L.httpResult(responses[i]);
    const srcUpdate = { source_id: src.source_id, last_fetched_at: nowIso };
    let parsed = null;
    if (src.plan_error) {
      res.ok = false; res.error = src.plan_error;
    }
    if (res.ok) {
      parsed = String(src.type).toLowerCase() === 'jgrants' ? L.parseJgrants(res.body) : L.parseFeed(res.body);
      if (parsed.error && parsed.items.length === 0) { res.ok = false; res.error = parsed.error; }
    }
    if (!res.ok) {
      const fails = L.toNum(src.consecutive_failures, 0) + 1;
      Object.assign(srcUpdate, { last_status: 'エラー', last_error: res.error, consecutive_failures: fails, last_item_count: 0, last_new_count: 0 });
      errors.push({ timestamp: nowIso, workflow: 'A_collect', stage: 'fetch', source_id: src.source_id, item_id: '', message: res.error, detail: `${src.url || src.plan_error}${fails >= 3 ? ` / ${fails}回連続失敗` : ''}` });
      out.push({ _type: 'source', row: L.toRow('sources', srcUpdate, { partial: true }) });
      return;
    }
    const maxAge = L.toNum(src.max_age_days, settings.max_age_days);
    const maxItems = L.toNum(src.max_items, 30);
    let count = 0;
    for (const it of parsed.items) {
      stats.fetched++;
      const text = `${it.title} ${it.description}`;
      const kw = L.keywordFilter(text, src.include_keywords, src.exclude_keywords);
      if (!kw.pass) { stats.filtered++; continue; }
      const pub = it.published_at ? it.published_at.slice(0, 10) : '';
      const age = pub ? L.daysBetweenYmd(pub, today) : null;
      if (age !== null && age > maxAge) { stats.filtered++; continue; }
      if (it.end_date && it.end_date < today) { stats.filtered++; continue; } // 終了済み
      if (!it.link) { stats.filtered++; continue; }
      // 対象地域の推定（タイトルと jGrants の対象地域だけで判定。本文の会社所在地で誤判定しないため）
      if (L.prefilterRegion(`${it.title} ${it.area_text || ''}`, targets).decision === 'out') { stats.filtered++; stats.out_of_area = (stats.out_of_area || 0) + 1; continue; }
      if (count >= maxItems) { stats.filtered++; continue; }
      count++;
      candidates.push({
        title: it.title, link: it.link, guid: it.guid, description: it.description,
        fetch_url: it.fetch_url || it.link, published_at: it.published_at, end_date: it.end_date || '',
        source_id: src.source_id, source_name: src.name, source_trust: src.trust || 'media',
        genre: L.guessGenre(`${text} ${(it.categories || []).join(' ')}`, src.genre_default),
      });
    }
    srcUpdate._candidates = count;
    Object.assign(srcUpdate, { last_status: 'OK', last_error: '', consecutive_failures: 0, last_item_count: parsed.items.length });
    out.push({ _type: 'source', row: srcUpdate });
  });

  // 重複排除（既存行 + 今回の取得分の中）
  const { kept, duplicates } = L.dedupItems(candidates, existing, { similarityThreshold: 0.8 });
  stats.duplicates = duplicates.length;
  for (const c of kept) {
    perSourceNew[c.source_id] = (perSourceNew[c.source_id] || 0) + 1;
    const row = Object.assign({}, c, {
      item_id: `itm_${c.dedup_key.slice(0, 16)}`,
      status: L.STATUS.NEW,
      fetched_at: nowIso,
      retry_count: 0,
      updated_at: nowIso,
    });
    out.push({ _type: 'item', row: L.toRow('items', row) });
  }
  stats.new_items = kept.length;
  for (const o of out) {
    if (o._type !== 'source') continue;
    if (o.row.last_status === 'OK') o.row.last_new_count = perSourceNew[o.row.source_id] || 0;
    delete o.row._candidates;
    o.row = L.toRow('sources', o.row, { partial: true });
  }
  stats.errors = errors.length;
  for (const e of errors) out.push({ _type: 'error', row: L.toRow('errors', e) });
  out.push({ _type: 'run', row: L.toRow('run_log', {
    timestamp: nowIso, workflow: 'A_collect',
    summary: `情報源${plans.length}件を取得、新規${stats.new_items}件${stats.out_of_area ? `（対象地域外で除外${stats.out_of_area}件）` : ''}`,
    fetched: stats.fetched, new_items: stats.new_items, duplicates: stats.duplicates, filtered: stats.filtered, errors: stats.errors,
    analyzed: '', cost_jpy: '',
  }) });
  return out;
}

module.exports = { run };

    return module.exports;
  })(),
  analyze_select: (function () {
    var module = { exports: {} };
'use strict';
// Workflow B / Select Targets：未評価の行を優先度順に選び、今日の予算内の件数に絞る
// 入力: Read Items / 参照: Read Settings, Read Cost Log
// 出力: 対象ごとに { item, url: robots.txt の URL, user_agent }

function run(ctx, L, options) {
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const costRows = L.fromRows(ctx.node('Read Cost Log'));
  const month = L.jstMonth(ctx.now);
  const budget = L.budgetAllowance(costRows, month, settings, L.jstDate(ctx.now), (options && options.provider) || settings.ai_provider);
  const rows = L.fromRows(ctx.input).filter((r) => r.item_id && r.status === L.STATUS.NEW);
  // 優先度（キーワード判定）の高い順、同点なら新しい順
  const pr = new Map(rows.map((r) => [r.item_id, L.priorityScore(r)]));
  rows.sort((a, b) => (pr.get(b.item_id) - pr.get(a.item_id)) ||
    String(b.published_at || b.fetched_at || '').localeCompare(String(a.published_at || a.fetched_at || '')));
  const targets = rows.slice(0, budget.max_items);
  return targets.map((item) => {
    const fetchUrl = L.isHttpUrl(item.fetch_url) ? item.fetch_url : item.link;
    return {
      item,
      fetch_url: L.isHttpUrl(fetchUrl) ? fetchUrl : '',
      url: L.isHttpUrl(fetchUrl) ? `${L.originOf(fetchUrl)}/robots.txt` : '',
      user_agent: settings.user_agent,
      budget,
    };
  });
}

module.exports = { run };

    return module.exports;
  })(),
  robots_decide: (function () {
    var module = { exports: {} };
'use strict';
// 共通 / Robots Decision：robots.txt の結果から取得可否を決める
// 入力: robots.txt 取得結果（前段 Code ノードと 1:1）
// 参照: options.prev（前段ノード名）、options.urlField（取得したい URL のフィールド名）
// 出力: 前段の json に { robots_allowed, robots_reason, url: 取得 URL or '' } を加えたもの

function run(ctx, L, options) {
  const prev = ctx.node(options.prev);
  const responses = ctx.input;
  if (prev.length !== responses.length) throw new Error(`${options.prev}(${prev.length})と robots 取得(${responses.length})の件数が一致しない`);
  return prev.map((p, i) => {
    const target = p[options.urlField];
    const o = Object.assign({}, p);
    if (!L.isHttpUrl(target) || !L.isHttpUrl(p.url)) {
      Object.assign(o, { [`${options.prefix}_robots_allowed`]: false, [`${options.prefix}_robots_reason`]: '取得対象URLなし', url: '' });
      return o;
    }
    const res = L.httpResult(responses[i]);
    const decision = L.decideFromResponse(res.status, res.body, L.pathWithQuery(target), p.user_agent);
    Object.assign(o, {
      [`${options.prefix}_robots_allowed`]: decision.allowed,
      [`${options.prefix}_robots_reason`]: decision.reason,
      url: decision.allowed ? target : '',
    });
    return o;
  });
}

module.exports = { run };

    return module.exports;
  })(),
  analyze_build_request: (function () {
    var module = { exports: {} };
'use strict';
// Workflow B / Build AI Request：本文抽出と OpenAI リクエスト作成
// 入力: Fetch Page の出力（Robots Decision と 1:1）/ 参照: Robots Decision, Read Settings
// 出力: { ...前段, source_text, links, page_status, openai_request, skip_ai }

function run(ctx, L) {
  const prev = ctx.node('Robots Decision');
  const responses = ctx.input;
  if (prev.length !== responses.length) throw new Error(`Robots Decision(${prev.length})とFetch Page(${responses.length})の件数が一致しない`);
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const today = L.jstDate(ctx.now);
  return prev.map((p, i) => {
    const item = p.item;
    let pageText = '';
    let links = [];
    let pageStatus = '';
    if (p.url) {
      const res = L.httpResult(responses[i]);
      if (res.ok) {
        if (/api\.jgrants-portal\.go\.jp/.test(p.url)) {
          pageText = L.jgrantsDetailToText(res.body, settings.source_text_max_chars);
        } else {
          pageText = L.htmlToText(res.body, settings.source_text_max_chars);
          links = L.extractLinks(res.body, p.url, 80);
        }
        pageStatus = pageText ? '本文取得' : '本文抽出失敗';
      } else {
        pageStatus = `本文取得失敗(${res.error})`;
      }
    } else {
      pageStatus = `本文未取得(${p.page_robots_reason})`;
    }
    // フィードの説明文も本文の一部として扱う（取得できなかった場合のフォールバック）
    const parts = [`タイトル: ${item.title}`];
    if (item.description) parts.push(`フィード要約: ${item.description}`);
    if (pageText) parts.push(`本文:\n${pageText}`);
    const sourceText = parts.join('\n').slice(0, settings.source_text_max_chars + 2000);
    const tooShort = L.normalizeForMatch(sourceText).length < 40;
    const req = tooShort ? null : L.buildExtractionRequest({ item, sourceText, links, settings, today });
    return Object.assign({}, p, {
      source_text: sourceText,
      links,
      page_status: pageStatus,
      page_fetched: !!pageText,
      skip_ai: tooShort,
      skip_reason: tooShort ? '評価に必要な本文がない' : '',
      openai_request: req,
      url: '',
    });
  });
}

module.exports = { run };

    return module.exports;
  })(),
  analyze_evaluate: (function () {
    var module = { exports: {} };
'use strict';
// Workflow B / Validate Extraction：AI 出力の検証と公式 URL の決定
// 入力: OpenAI Extract の出力（Build AI Request と 1:1）/ 参照: Build AI Request
// 出力: { ...前段（openai_request は除去）, ai_ok, ai_error, extraction, issues, usage, official_url, official_mode, url: 公式 robots.txt or '' }

const PRIMARY_TRUST = ['official', 'primary_company'];

function run(ctx, L) {
  const prev = ctx.node('Build AI Request');
  const responses = ctx.input;
  if (prev.length !== responses.length) throw new Error(`Build AI Request(${prev.length})とOpenAI Extract(${responses.length})の件数が一致しない`);
  const today = L.jstDate(ctx.now);
  return prev.map((p, i) => {
    const o = Object.assign({}, p);
    delete o.openai_request;
    o.url = '';
    if (p.skip_ai) {
      Object.assign(o, { ai_ok: false, ai_error: p.skip_reason, extraction: null, issues: [], usage: null, official_mode: 'none' });
      return o;
    }
    const parsed = L.parseChatResponse(responses[i]);
    o.usage = parsed.usage;
    o.model = parsed.model || (p.openai_request && p.openai_request.model) || '';
    if (!parsed.ok) {
      Object.assign(o, { ai_ok: false, ai_error: parsed.error, extraction: null, issues: [], official_mode: 'none' });
      return o;
    }
    const v = L.validateExtraction(parsed.data, {
      sourceText: p.source_text,
      allowedUrls: (p.links || []).map((l) => l.url),
      articleUrl: p.item.link,
      today,
    });
    Object.assign(o, { ai_ok: true, ai_error: '', extraction: v.data, issues: v.issues, critical: v.critical });
    // 公式情報の確認方法を決める
    const trust = p.item.source_trust;
    const d = v.data || {};
    if (PRIMARY_TRUST.includes(trust)) {
      // 一次情報（企業の発表・官公庁）。本文の根拠検証が通っていれば公式確認済みとみなす
      o.official_url = d.official_url || p.item.link;
      o.official_mode = p.page_fetched || trust === 'official' ? 'primary' : 'primary_feed_only';
    } else if (d.official_url && !L.sameSite(d.official_url, p.item.link)) {
      o.official_url = d.official_url;
      o.official_mode = 'fetch';
      o.url = `${L.originOf(d.official_url)}/robots.txt`;
    } else {
      o.official_url = d.official_url || '';
      o.official_mode = 'none';
    }
    return o;
  });
}

module.exports = { run };

    return module.exports;
  })(),
  analyze_finalize: (function () {
    var module = { exports: {} };
'use strict';
// Workflow B / Finalize：公式ページ照合 → 採点 → 投稿案 → ステータス決定
// 入力: Fetch Official Page の出力（Official Robots Decision と 1:1）
// 参照: Official Robots Decision, Read Settings, Read Items
// 出力: _type = item_update | cost | error | run

function run(ctx, L, options) {
  const provider = (options && options.provider) || null;
  const prev = ctx.node('Official Robots Decision');
  const responses = ctx.input;
  if (prev.length !== responses.length) throw new Error(`Official Robots Decision(${prev.length})とFetch Official Page(${responses.length})の件数が一致しない`);
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const allItems = L.fromRows(ctx.node('Read Items'));
  const S = L.STATUS;
  const nowIso = L.toJstIso(ctx.now);
  const today = L.jstDate(ctx.now);
  const month = L.jstMonth(ctx.now);
  const out = [];
  let totalCost = 0;
  const counts = {};
  // 既に有効な同一キャンペーン（重複判定用）
  const activeCampaigns = new Map();
  for (const r of allItems) {
    if (r.campaign_key && [S.PENDING, S.APPROVED, S.POSTED, S.REVIEW].includes(r.status)) activeCampaigns.set(r.campaign_key, r.item_id);
  }

  prev.forEach((p, i) => {
    const item = p.item;
    const upd = { item_id: item.item_id, analyzed_at: nowIso, updated_at: nowIso, model: p.model || '' };

    // 費用記録（API 呼び出しがあった場合のみ）
    if (p.usage) {
      const c = L.estimateCost(p.usage, settings, provider || settings.ai_provider);
      totalCost += c.cost_jpy;
      out.push({ _type: 'cost', row: L.toRow('cost_log', Object.assign({ timestamp: nowIso, month, workflow: 'B_analyze', item_id: item.item_id, model: p.model || (provider === 'gemini' ? settings.gemini_model : settings.openai_model) }, c)) });
    }

    if (!p.ai_ok) {
      const retries = L.toNum(item.retry_count, 0) + 1;
      Object.assign(upd, { status: S.ERROR, error_message: p.ai_error, retry_count: retries, rank: '要確認' });
      out.push({ _type: 'error', row: L.toRow('errors', { timestamp: nowIso, workflow: 'B_analyze', stage: 'ai', source_id: item.source_id, item_id: item.item_id, message: p.ai_error, detail: p.page_status }) });
      out.push({ _type: 'item_update', row: L.toRow('items', upd, { partial: true }) });
      counts[S.ERROR] = (counts[S.ERROR] || 0) + 1;
      return;
    }

    const d = p.extraction || {};
    if (!d.is_savings_offer) {
      Object.assign(upd, { status: S.REJECTED, rank: '', reject_reason: `自動判定: 節約情報ではない（${d.not_offer_reason || '理由なし'}）`, genre: d.genre || item.genre, summary: d.summary || '', error_message: '' });
      out.push({ _type: 'item_update', row: L.toRow('items', upd, { partial: true }) });
      counts[S.REJECTED] = (counts[S.REJECTED] || 0) + 1;
      return;
    }

    // 公式情報の確認
    let official = { status: 'unverified', detail: [] };
    if (p.official_mode === 'primary') official = { status: p.critical ? 'unverified' : 'verified', detail: ['一次情報（発表元のページ）'] };
    else if (p.official_mode === 'primary_feed_only') official = { status: 'partial', detail: ['一次情報だが本文未取得（フィード要約のみ）'] };
    else if (p.official_mode === 'fetch') {
      if (p.url) {
        const res = L.httpResult(responses[i]);
        official = res.ok ? L.verifyAgainstOfficial(d, L.htmlToText(res.body, 30000)) : { status: 'unverified', detail: [`公式ページ取得失敗: ${res.error}`] };
      } else official = { status: 'unverified', detail: [`公式ページ未取得: ${p.official_robots_reason || ''}`] };
    } else official.detail = ['公式URLが本文から特定できない'];

    const targets = L.parseTargetAreas(settings.target_areas);
    let area = L.matchArea(d.area_scope, d.areas, targets);
    if (area.decision === 'unknown') {
      // AI で判断できない場合はタイトル等から推定
      const pre = L.prefilterRegion(`${item.title} ${d.audience_note || ''} ${d.summary || ''}`, targets);
      if (pre.decision === 'out') area = { decision: 'out', label: pre.prefectures.join('・') + '（推定）' };
    }
    const ev = L.evaluate(d, { settings, today, areaDecision: area.decision, publishedDate: item.published_at ? String(item.published_at).slice(0, 10) : '', officialStatus: official.status });
    const campaignKey = L.campaignKeyFor(d.provider, d.campaign_name, d.end_date);
    const postUrl = p.official_url || item.link;
    const post = ev.evaluable ? L.buildPost({ data: d, evaluation: ev, url: postUrl, settings }) : null;

    const reviewReasons = [];
    if (!ev.evaluable) reviewReasons.push('評価不能（特典額を確認できない）');
    if (p.critical) reviewReasons.push('必須項目の検証に失敗');
    if (official.status === 'unverified') reviewReasons.push('公式情報で未確認');
    if (d.confidence === 'low') reviewReasons.push('抽出の確度が低い');
    if (post && !post.within_limit) reviewReasons.push('投稿文が文字数上限を超過');
    if ((p.issues || []).length >= 3) reviewReasons.push('検証で複数の不一致');

    let status = reviewReasons.length ? S.REVIEW : S.PENDING;
    let rejectReason = '';
    if (d.end_date && d.end_date < today) status = S.EXPIRED;
    if (status !== S.EXPIRED && area.decision === 'out') { status = S.REJECTED; rejectReason = `自動: 対象地域外（${area.label}）`; }
    if (area.decision === 'unknown' && targets.enabled && status === S.PENDING) reviewReasons.push('対象地域を確認');
    const dupOf = campaignKey && activeCampaigns.get(campaignKey);
    if (status !== S.EXPIRED && dupOf && dupOf !== item.item_id) { status = S.REJECTED; rejectReason = `重複キャンペーン: ${dupOf}`; }
    if (campaignKey && !dupOf && [S.PENDING, S.REVIEW].includes(status)) activeCampaigns.set(campaignKey, item.item_id);

    Object.assign(upd, {
      status,
      rank: ev.evaluable ? ev.rank : '要確認',
      score: ev.evaluable ? ev.score : '',
      genre: d.genre || item.genre,
      campaign_name: d.campaign_name || '',
      provider: d.provider || '',
      net_savings_yen: ev.evaluable ? ev.net_savings_yen : '',
      reward_value_yen: ev.evaluable ? ev.reward_value_yen : '',
      required_spend_yen: L.isNum(d.required_spend_yen) ? d.required_spend_yen : '',
      est_minutes: ev.evaluable ? ev.est_minutes : '',
      yen_per_hour: ev.evaluable ? ev.yen_per_hour : '',
      start_date: d.start_date || '',
      end_date: d.end_date || item.end_date || '',
      audience: [d.audience_note || L.AUDIENCE_LABEL[d.audience] || '', area.label && area.decision !== 'unknown' ? `地域:${area.label}` : ''].filter(Boolean).join(' / '),
      key_conditions: (d.key_conditions || []).join(' / '),
      risks: (d.risks || []).join(' / '),
      flags: (ev.flags || []).join(' / '),
      official_url: p.official_url || '',
      official_status: `${official.status}: ${(official.detail || []).join(' / ')}`.slice(0, 300),
      score_breakdown: ev.breakdown || '',
      scenarios_json: ev.scenarios || [],
      evidence_json: (d.rewards || []).map((r) => ({ kind: r.kind, amount: r.amount_yen, rate: r.rate_percent, cap: r.cap_yen, evidence: r.evidence })),
      validation_issues: (p.issues || []).concat(post && post.hook_issue ? [`一言要約を不採用: ${post.hook_issue}`] : []).join(' / '),
      summary: d.summary || '',
      post_text: post ? post.text : '',
      post_length: post ? post.length : '',
      campaign_key: campaignKey,
      review_note: reviewReasons.join(' / '),
      reject_reason: rejectReason,
      error_message: '',
    });
    out.push({ _type: 'item_update', row: L.toRow('items', upd, { partial: true }) });
    counts[status] = (counts[status] || 0) + 1;
  });

  out.push({ _type: 'run', row: L.toRow('run_log', {
    timestamp: nowIso, workflow: 'B_analyze',
    summary: `評価${prev.length}件: ${Object.entries(counts).map(([k, v]) => `${k}${v}`).join(' ')}`,
    analyzed: prev.length, errors: counts[S.ERROR] || 0, cost_jpy: L.round(totalCost, 3),
  }) });
  return out;
}

module.exports = { run };

    return module.exports;
  })(),
  approval_manage: (function () {
    var module = { exports: {} };
'use strict';
// Workflow C / Manage Approvals：期限切れ・承認ガード・重複投稿防止・エラー再試行・日次集計
// 入力: Read Items / 参照: Read Settings, Read Cost Log
// 出力: _type = item_update | run | error

function run(ctx, L) {
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const costRows = L.fromRows(ctx.node('Read Cost Log'));
  const nowIso = L.toJstIso(ctx.now);
  const today = L.jstDate(ctx.now);
  const month = L.jstMonth(ctx.now);
  const rows = L.fromRows(ctx.input);
  const { updates, stats, warnings } = L.manageItems(rows, { today, nowIso, settings });
  const out = updates.map((u) => ({ _type: 'item_update', row: L.toRow('items', u, { partial: true }) }));
  const spent = L.monthSpentJpy(costRows, month);
  const budgetNote = spent >= settings.monthly_budget_jpy ? ' / 月次予算上限に到達（AI評価停止中）' : '';
  for (const w of warnings) out.push({ _type: 'error', row: L.toRow('errors', { timestamp: nowIso, workflow: 'C_approval', stage: 'status', source_id: '', item_id: '', message: w, detail: '' }) });
  out.push({ _type: 'run', row: L.toRow('run_log', {
    timestamp: nowIso, workflow: 'C_approval',
    summary: `更新${updates.length}件 / ${Object.entries(stats).map(([k, v]) => `${k}${v}`).join(' ')} / 今月のAI費用 約${spent}円（予算${settings.monthly_budget_jpy}円）${budgetNote}`,
    errors: warnings.length, cost_jpy: spent,
  }) });
  return out;
}

module.exports = { run };

    return module.exports;
  })()
};

var __SETUP = {"settings":[["ai_provider","gemini","AI の提供元（gemini / openai）。Apps Script 版で使用。n8n 版は常に OpenAI"],["gemini_model","gemini-flash-lite-latest","Gemini のモデル名（無料枠のあるモデルを指定）"],["gemini_price_input_per_1m_usd",0,"Gemini 入力単価(USD/100万トークン)。無料枠なら 0"],["gemini_price_output_per_1m_usd",0,"Gemini 出力単価(USD/100万トークン)。無料枠なら 0"],["ai_daily_max_items",150,"1日に AI 評価する最大件数（無料枠の回数制限対策）"],["ai_call_interval_ms",4500,"AI 呼び出しの間隔（ミリ秒）。無料枠の1分あたり回数制限対策"],["openai_model","gpt-5-mini","OpenAI のモデル名。単価を変えたら price_* も更新する"],["openai_max_completion_tokens",6000,"1件あたりの最大出力トークン（推論トークンを含む）"],["openai_reasoning_effort","low","gpt-5 系の推論量（minimal/low/medium/high）。空欄で送信しない"],["max_items_per_run",10,"Workflow B が1回で評価する最大件数"],["source_text_max_chars",12000,"AI に渡す本文の最大文字数（費用に直結）"],["monthly_budget_jpy",1000,"AI 費用の月次上限（円）。残予算を残り日数で割った額を1日の上限として配分する"],["usd_jpy",155,"費用換算用の為替レート"],["price_input_per_1m_usd",0.25,"入力100万トークンあたりの単価(USD)。OpenAI の最新価格に合わせて更新"],["price_output_per_1m_usd",2,"出力100万トークンあたりの単価(USD)。OpenAI の最新価格に合わせて更新"],["point_rate_major",1,"主要ポイント（通常ポイント）の円換算率"],["point_rate_minor",0.8,"その他ポイントの円換算率"],["point_rate_limited",0.7,"期間限定ポイントの円換算率"],["coupon_rate",0.8,"クーポン（次回利用が必要）の円換算率"],["free_item_rate",0.7,"無料でもらえる物品の円換算率（定価に対して）"],["other_reward_rate",0.5,"その他の特典の円換算率"],["major_point_programs","楽天|dポイント|Ponta|PayPay|Vポイント|WAON|nanaco|Amazon|JRE|マイル|Tポイント|au PAY","主要ポイントとみなす名称（| 区切り）"],["hourly_value_floor_jpy",1000,"参考値: 時間価値の下限（円/時）"],["rank_cap_unverified",74,"公式未確認の場合の点数上限"],["rank_cap_partial",89,"公式で一部のみ確認できた場合の点数上限"],["post_max_weighted",280,"X の重み付き文字数上限"],["post_hashtags","#節約 #お得情報","投稿末尾のハッシュタグ（空欄で付けない）"],["post_disclaimer","※条件は公式で要確認","投稿に入れる注意書き（空欄で付けない）"],["dup_post_window_days",30,"同一キャンペーンの再投稿を防ぐ日数"],["max_retries",3,"エラー時の再評価回数の上限"],["target_areas","全国|広島県|山口県岩国市|山口県和木町|山口県柳井市|山口県周防大島町|山口県上関町|山口県田布施町|山口県平生町|山口県光市|山口県下松市|山口県周南市","対象地域（| 区切り）。「全国」/ 都道府県名（県全体）/ 都道府県名+市町村名（その市町だけ）。空欄で絞り込まない"],["max_age_days",21,"情報源で指定がない場合の、取り込む記事の最大経過日数"],["backlog_days",7,"未評価のままこの日数を過ぎた行は自動で却下（優先度が低く AI 評価されなかったもの）"],["user_agent","SavingsInfoBot/0.1 (+n8n; respects robots.txt)","HTTP 取得時の User-Agent（robots.txt 判定にも使用）"]],"sources":[{"source_id":"prtimes_all","enabled":"TRUE","name":"PR TIMES 新着プレスリリース","type":"rss","url":"https://prtimes.jp/index.rdf","trust":"primary_company","genre_default":"other","include_keywords":"キャンペーン|還元|ポイント|プレゼント|無料|割引|半額|値下げ|クーポン|セール|キャッシュバック|特典|お得","exclude_keywords":"ウェビナー|セミナー|講座|法人向け|BtoB|導入事例|採用|資金調達|説明会|展示会|カンファレンス|求人|決算|業務提携|ホワイトペーパー|診断|参加費無料|入場無料|スクール|フェス|調査|レポート|のポイント」|ポイントを解説|ポイントとは|受講|体験会|イベント|展示|講演|想定年利|高利回り|利回り|元本保証|ファンド|暗号資産|学ぶ|資産運用|分散投資|投資","max_items":15,"max_age_days":7,"fetch_interval_hours":2,"tos_note":"企業の一次発表。robots.txt は全体許可。記事本文の転載はせず、要約とリンクのみ投稿する"},{"source_id":"ktai_watch","enabled":"TRUE","name":"ケータイ Watch","type":"rss","url":"https://k-tai.watch.impress.co.jp/data/rss/1.0/ktw/feed.rdf","trust":"media","genre_default":"telecom","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|プレゼント|キャッシュバック|お得|料金|セール|クーポン","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":10,"max_age_days":7,"fetch_interval_hours":4,"tos_note":"報道記事。発見用途のみ。公式ページで照合する。収益化時は利用規約を再確認"},{"source_id":"travel_watch","enabled":"TRUE","name":"トラベル Watch","type":"rss","url":"https://travel.watch.impress.co.jp/data/rss/1.0/trw/feed.rdf","trust":"media","genre_default":"travel","include_keywords":"キャンペーン|割引|セール|無料|ポイント|マイル|クーポン|お得|半額|還元|値下げ","exclude_keywords":"付録|想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":10,"max_age_days":7,"fetch_interval_hours":4,"tos_note":"報道記事。発見用途のみ。公式ページで照合する"},{"source_id":"impress_watch","enabled":"TRUE","name":"Impress Watch","type":"rss","url":"https://www.watch.impress.co.jp/data/rss/1.0/ipw/feed.rdf","trust":"media","genre_default":"other","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|プレゼント|キャッシュバック|お得|セール|クーポン|半額","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":10,"max_age_days":7,"fetch_interval_hours":4,"tos_note":"報道記事。発見用途のみ。robots.txt は /docs/kyodonews/ 等を Googlebot に制限（本システムは対象外）"},{"source_id":"itmedia_mobile","enabled":"TRUE","name":"ITmedia Mobile","type":"rss","url":"https://rss.itmedia.co.jp/rss/2.0/mobile.xml","trust":"media","genre_default":"telecom","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|プレゼント|キャッシュバック|お得|料金|セール","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":10,"max_age_days":7,"fetch_interval_hours":4,"tos_note":"報道記事。ITmedia 利用規約で記事の無断転載は禁止。本文は転載せず要約とリンクのみ"},{"source_id":"itmedia_business","enabled":"TRUE","name":"ITmedia ビジネスオンライン","type":"rss","url":"https://rss.itmedia.co.jp/rss/2.0/business.xml","trust":"media","genre_default":"other","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|セール|お得|半額","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":5,"max_age_days":7,"fetch_interval_hours":6,"tos_note":"報道記事。ITmedia 利用規約で記事の無断転載は禁止。本文は転載せず要約とリンクのみ"},{"source_id":"kakaku_mag","enabled":"TRUE","name":"価格.comマガジン","type":"rss","url":"https://kakakumag.com/rss/","trust":"media","genre_default":"other","include_keywords":"キャンペーン|還元|ポイント|割引|値下げ|無料|セール|お得|半額|クーポン","exclude_keywords":"おすすめ|ランキング|レビュー|想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":5,"max_age_days":7,"fetch_interval_hours":6,"tos_note":"robots.txt で /article/pr/ は禁止（自動で取得を見送る）"},{"source_id":"jgrants","enabled":"TRUE","name":"jGrants 補助金（デジタル庁 公開API）","type":"jgrants","url":"https://api.jgrants-portal.go.jp/exp/v1/public/subsidies?keyword=%E8%A3%9C%E5%8A%A9%E9%87%91&sort=created_date&order=DESC&acceptance=1","trust":"official","genre_default":"subsidy","include_keywords":"","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":5,"max_age_days":60,"fetch_interval_hours":12,"tos_note":"公式API。大半は事業者向け。ポータル画面(www.jgrants-portal.go.jp)は robots.txt で禁止のため詳細はAPIで取得"},{"source_id":"caa_news","enabled":"FALSE","name":"消費者庁 新着情報","type":"rss","url":"https://www.caa.go.jp/news.rss","trust":"official","genre_default":"other","include_keywords":"注意|詐欺|被害|リコール","exclude_keywords":"想定年利|高利回り|利回り|元本保証|ファンド|暗号資産","max_items":5,"max_age_days":7,"fetch_interval_hours":24,"tos_note":"取得可。節約情報は少ないため既定は無効（悪質なお得話への注意喚起の参考用）"}],"views":{"review_queue":{"header":["item_id","status","rank","score","campaign_name","net_savings_yen","est_minutes","end_date","post_text","post_length","review_note","official_url","approved_by"],"formula":"=IFERROR(SORT(FILTER({items!A2:A,items!B2:B,items!C2:C,items!D2:D,items!G2:G,items!I2:I,items!J2:J,items!L2:L,items!N2:N,items!O2:O,items!P2:P,items!AA2:AA,items!R2:R}, (items!B2:B=\"承認待ち\")+(items!B2:B=\"要確認\")), 4, FALSE), \"承認待ち・要確認はありません\")"},"post_queue":{"header":["item_id","status","rank","score","campaign_name","net_savings_yen","est_minutes","end_date","post_text","post_length","review_note","official_url","approved_by"],"formula":"=IFERROR(FILTER({items!A2:A,items!B2:B,items!C2:C,items!D2:D,items!G2:G,items!I2:I,items!J2:J,items!L2:L,items!N2:N,items!O2:O,items!P2:P,items!AA2:AA,items!R2:R}, items!B2:B=\"承認済み\"), \"承認済み（投稿待ち）はありません\")"}}};

/* global SpreadsheetApp, UrlFetchApp, PropertiesService, LockService, CacheService, ScriptApp, Utilities, __LIB, __NODES, __SETUP */
// Google Apps Script 版のランタイム（n8n を使わず、スプレッドシートだけで動かす版）
// n8n 版と同じ scripts/nodes の処理を、同じ順序で呼び出す。
// HTTP は UrlFetchApp、シートは SpreadsheetApp、AI は Gemini（既定）または OpenAI。
// API キーはスクリプト プロパティにだけ保存し、シートやコードには書かない。

var L = __LIB;
var MAX_RUN_MS = 4.5 * 60 * 1000; // Apps Script の 1 回 6 分制限に余裕を持たせる
var HANDLERS = ['runCollect', 'runAnalyze', 'runApproval'];

// ---------------- メニュー ----------------
function onOpen() {
  SpreadsheetApp.getUi().createMenu('節約ボット')
    .addItem('① 初期設定（シート・設定の不足分を追加）', 'menuSetup')
    .addItem('② Gemini APIキーを設定', 'menuSetGeminiKey')
    .addSeparator()
    .addItem('今すぐ情報収集', 'runCollect')
    .addItem('今すぐAI分析', 'runAnalyze')
    .addItem('今すぐ承認管理', 'runApproval')
    .addSeparator()
    .addItem('自動実行を開始', 'menuStartAutomation')
    .addItem('自動実行を停止', 'menuStopAutomation')
    .addItem('状態を確認', 'menuStatus')
    .addItem('診断（うまく動かないとき）', 'menuDiagnose')
    .addItem('エラーの行を再評価する', 'menuRetryErrors')
    .addItem('おすすめ設定を適用（無料枠向け）', 'menuApplyFreeTierSettings')
    .addSeparator()
    .addItem('（任意）OpenAI APIキーを設定', 'menuSetOpenAiKey')
    .addToUi();
}

function menuSetup() {
  var r = setupSheets();
  SpreadsheetApp.getUi().alert('初期設定が完了しました。\n' + r.join('\n') + '\n\n次に「② Gemini APIキーを設定」を実行してください。');
}

function promptKey_(prop, title, help) {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt(title, help, ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var key = String(res.getResponseText() || '').trim();
  if (!key) { ui.alert('キーが空です。'); return; }
  PropertiesService.getScriptProperties().setProperty(prop, key);
  ui.alert('保存しました（末尾 ' + key.slice(-4) + '）。キーはこのスクリプトのプロパティにだけ保存され、シートには書かれません。');
}
function menuSetGeminiKey() { promptKey_('GEMINI_API_KEY', 'Gemini APIキー', 'Google AI Studio（https://aistudio.google.com/apikey）で作成したキーを貼り付けてください。'); }
function menuSetOpenAiKey() { promptKey_('OPENAI_API_KEY', 'OpenAI APIキー', 'settings シートの ai_provider を openai にした場合だけ使います。'); }

function menuStartAutomation() {
  removeTriggers_();
  ScriptApp.newTrigger('runCollect').timeBased().everyHours(2).create();
  ScriptApp.newTrigger('runAnalyze').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('runApproval').timeBased().atHour(7).nearMinute(10).everyDays(1).inTimezone('Asia/Tokyo').create();
  SpreadsheetApp.getUi().alert('自動実行を開始しました。\n・情報収集: 2時間ごと\n・AI分析: 1時間ごと\n・承認管理: 毎日7時ごろ\n\nX への投稿は自動では行いません。');
}
function menuStopAutomation() { var n = removeTriggers_(); SpreadsheetApp.getUi().alert('自動実行を停止しました（' + n + '件のトリガーを削除）。'); }
function removeTriggers_() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (HANDLERS.indexOf(t.getHandlerFunction()) >= 0) { ScriptApp.deleteTrigger(t); n++; }
  });
  return n;
}

function menuStatus() {
  var props = PropertiesService.getScriptProperties();
  var settings = L.loadSettings(L.fromRows(readSheet_('settings'))).settings;
  var today = L.jstDate(new Date());
  var cost = L.fromRows(readSheet_('cost_log'));
  var allowance = L.budgetAllowance(cost, L.jstMonth(new Date()), settings, today, settings.ai_provider);
  var triggers = ScriptApp.getProjectTriggers().filter(function (t) { return HANDLERS.indexOf(t.getHandlerFunction()) >= 0; })
    .map(function (t) { return t.getHandlerFunction(); });
  var items = L.fromRows(readSheet_('items'));
  var counts = {};
  items.forEach(function (r) { counts[r.status] = (counts[r.status] || 0) + 1; });
  SpreadsheetApp.getUi().alert([
    'AI: ' + settings.ai_provider + '（' + (settings.ai_provider === 'gemini' ? settings.gemini_model : settings.openai_model) + '）',
    'Gemini APIキー: ' + (props.getProperty('GEMINI_API_KEY') ? '設定済み' : '未設定'),
    'OpenAI APIキー: ' + (props.getProperty('OPENAI_API_KEY') ? '設定済み' : '未設定'),
    '自動実行: ' + (triggers.length ? triggers.join(', ') : '停止中'),
    '今日のAI評価: ' + allowance.calls_today + '件 / 上限 ' + settings.ai_daily_max_items + '件',
    '今月のAI費用: 約' + allowance.spent + '円 / 予算 ' + settings.monthly_budget_jpy + '円',
    '件数: ' + Object.keys(counts).map(function (k) { return k + ' ' + counts[k]; }).join('、'),
  ].join('\n'));
}

// ---------------- 実行（トリガー / メニューから呼ばれる） ----------------
function runCollect() { return guard_('A_collect', collect_); }
function runAnalyze() { return guard_('B_analyze', analyze_); }
function runApproval() { return guard_('C_approval', approval_); }

function guard_(name, fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) { console.log(name + ': 別の処理が実行中のためスキップ'); return null; }
  try {
    return fn(new Date());
  } catch (e) {
    // Workflow E 相当：停止したことを errors シートに記録し、例外を再送出（Google から失敗通知メールが届く）
    try {
      appendRows_('errors', [L.toRow('errors', { timestamp: L.toJstIso(new Date()), workflow: name, stage: 'script',
        source_id: '', item_id: '', message: '処理停止: ' + String(e && e.message || e).slice(0, 500), detail: String(e && e.stack || '').slice(0, 800) })]);
    } catch (e2) { console.error(e2); }
    throw e;
  } finally {
    lock.releaseLock();
  }
}

function ctx_(out, input, now) { return { input: input, node: function (n) { return out[n] || []; }, now: now }; }
function pick_(rows, type) { return rows.filter(function (x) { return x && x._type === type; }).map(function (x) { return x.row; }); }

// Workflow A：情報収集
function collect_(now) {
  var out = {};
  out['Read Settings'] = readSheet_('settings');
  out['Read Items'] = readSheet_('items');
  var plan = __NODES.collect_plan.run(ctx_(out, readSheet_('sources'), now), L, {});
  out['Plan Fetch'] = plan;
  if (plan.length === 0) return { fetched: 0 };
  var responses = plan.map(function (p, i) { if (i) Utilities.sleep(1000); return fetchHttp_(p.url, p.user_agent); });
  var res = __NODES.collect_parse.run(ctx_(out, responses, now), L, {});
  appendRows_('items', pick_(res, 'item'));
  updateRows_('sources', 'source_id', pick_(res, 'source'));
  appendRows_('errors', pick_(res, 'error'));
  appendRows_('run_log', pick_(res, 'run'));
  return { new_items: pick_(res, 'item').length };
}

// Workflow B：AI 分析
function analyze_(now) {
  var started = Date.now();
  var out = {};
  out['Read Settings'] = readSheet_('settings');
  out['Read Cost Log'] = readSheet_('cost_log');
  out['Read Items'] = readSheet_('items');
  var settings = L.loadSettings(L.fromRows(out['Read Settings'])).settings;
  var provider = settings.ai_provider === 'openai' ? 'openai' : 'gemini';
  var select = __NODES.analyze_select.run(ctx_(out, out['Read Items'], now), L, { provider: provider });
  out['Select Targets'] = select;
  if (select.length === 0) return { analyzed: 0 };

  var robots = select.map(function (p) { return fetchRobots_(p.url, p.user_agent); });
  out['Robots Decision'] = __NODES.robots_decide.run(ctx_(out, robots, now), L, { prev: 'Select Targets', urlField: 'fetch_url', prefix: 'page' });
  var pages = out['Robots Decision'].map(function (p, i) { if (i && p.url) Utilities.sleep(1500); return fetchHttp_(p.url, p.user_agent); });
  var requests = __NODES.analyze_build_request.run(ctx_(out, pages, now), L, {});

  // AI 呼び出し（時間切れ・回数制限に達したら、残りは「未評価」のまま次回へ）
  var responses = [];
  var stopReason = '';
  for (var i = 0; i < requests.length; i++) {
    if (Date.now() - started > MAX_RUN_MS) { stopReason = '実行時間の上限に近づいたため'; break; }
    var r = requests[i];
    if (r.skip_ai) { responses.push({ error: { message: 'skip' } }); continue; }
    var ai = callAi_(r.openai_request, settings, provider);
    if (ai.rateLimited) { stopReason = 'AIの回数制限（HTTP 429）に達したため'; break; }
    responses.push(ai.json);
    Utilities.sleep(settings.ai_call_interval_ms || 0);
  }
  out['Build AI Request'] = requests.slice(0, responses.length);
  var extra = [];
  if (stopReason) {
    extra.push(L.toRow('errors', { timestamp: L.toJstIso(now), workflow: 'B_analyze', stage: 'ai_limit', source_id: '', item_id: '',
      message: stopReason + '、' + (requests.length - responses.length) + '件を次回に繰り越し', detail: '' }));
  }
  if (responses.length === 0) { appendRows_('errors', extra); return { analyzed: 0 }; }

  out['Validate Extraction'] = __NODES.analyze_evaluate.run(ctx_(out, responses, now), L, {});
  var offRobots = out['Validate Extraction'].map(function (p) { return fetchRobots_(p.url, p.user_agent); });
  out['Official Robots Decision'] = __NODES.robots_decide.run(ctx_(out, offRobots, now), L, { prev: 'Validate Extraction', urlField: 'official_url', prefix: 'official' });
  var offPages = out['Official Robots Decision'].map(function (p) { return fetchHttp_(p.url, p.user_agent); });
  var fin = __NODES.analyze_finalize.run(ctx_(out, offPages, now), L, { provider: provider });

  updateRows_('items', 'item_id', pick_(fin, 'item_update'));
  appendRows_('cost_log', pick_(fin, 'cost'));
  appendRows_('errors', pick_(fin, 'error').concat(extra));
  appendRows_('run_log', pick_(fin, 'run'));
  return { analyzed: responses.length };
}

// Workflow C：承認管理
function approval_(now) {
  var out = {};
  out['Read Settings'] = readSheet_('settings');
  out['Read Cost Log'] = readSheet_('cost_log');
  var res = __NODES.approval_manage.run(ctx_(out, readSheet_('items'), now), L, {});
  updateRows_('items', 'item_id', pick_(res, 'item_update'));
  appendRows_('errors', pick_(res, 'error'));
  appendRows_('run_log', pick_(res, 'run'));
  return { updated: pick_(res, 'item_update').length };
}

// ---------------- HTTP ----------------
// n8n の HTTP Request ノード（fullResponse）と同じ形 { statusCode, body, headers } / { error } を返す
function fetchHttp_(url, ua) {
  if (!url) return { error: { message: 'skip' } };
  try {
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, validateHttpsCertificates: true,
      headers: { 'User-Agent': ua || L.DEFAULT_SETTINGS.user_agent } });
    var headers = res.getHeaders() || {};
    return { statusCode: res.getResponseCode(), headers: headers, body: decodeBody_(res, headers) };
  } catch (e) {
    return { error: { message: String(e && e.message || e) } };
  }
}

// robots.txt は 6 時間キャッシュ（同じサイトに何度もアクセスしない）
function fetchRobots_(url, ua) {
  if (!url) return { error: { message: 'skip' } };
  var cache = CacheService.getScriptCache();
  var key = 'robots:' + L.hashKey(url);
  var hit = cache.get(key);
  if (hit) { try { return JSON.parse(hit); } catch (e) { /* 再取得 */ } }
  var r = fetchHttp_(url, ua);
  var slim = r.error ? r : { statusCode: r.statusCode, body: String(r.body || '').slice(0, 50000), headers: {} };
  try { cache.put(key, JSON.stringify(slim), 6 * 3600); } catch (e) { /* 大きすぎる場合はキャッシュしない */ }
  return slim;
}

// 文字コード判定（Content-Type → XML 宣言 / meta charset → UTF-8）。Shift_JIS・EUC-JP のフィードにも対応
function decodeBody_(res, headers) {
  var ct = '';
  Object.keys(headers).forEach(function (k) { if (k.toLowerCase() === 'content-type') ct = String(headers[k]); });
  var m = ct.match(/charset=["']?([\w-]+)/i);
  var charset = m ? m[1] : '';
  if (!charset) {
    var bytes = res.getBlob().getBytes();
    var head = '';
    for (var i = 0; i < Math.min(bytes.length, 2048); i++) { var b = bytes[i] & 0xff; head += b < 128 ? String.fromCharCode(b) : ' '; }
    var m2 = head.match(/encoding=["']([\w-]+)["']/i) || head.match(/<meta[^>]+charset=["']?([\w-]+)/i);
    charset = m2 ? m2[1] : 'UTF-8';
  }
  var norm = charset.toLowerCase();
  if (norm === 'shift-jis' || norm === 'sjis' || norm === 'x-sjis' || norm === 'windows-31j' || norm === 'cp932') charset = 'Shift_JIS';
  try { return res.getContentText(charset); } catch (e) { return res.getContentText('UTF-8'); }
}

// ---------------- AI ----------------
// Gemini で試すモデルの順番（モデル名の変更・提供終了に自動で追従する）
var GEMINI_FALLBACK_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'];

function geminiModels_(settings) {
  var props = PropertiesService.getScriptProperties();
  var list = [props.getProperty('GEMINI_MODEL_OK'), settings.gemini_model].concat(GEMINI_FALLBACK_MODELS);
  var seen = {};
  return list.filter(function (m) { if (!m || seen[m]) return false; seen[m] = true; return true; });
}

function postJson_(url, headers, payload) {
  try {
    var res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: headers,
      payload: JSON.stringify(payload), muteHttpExceptions: true });
    return { code: res.getResponseCode(), body: L.safeJsonParse(res.getContentText('UTF-8'), null) };
  } catch (e) {
    return { code: 0, body: null, netError: String(e && e.message || e) };
  }
}

function errText_(r) {
  if (r.netError) return '通信エラー: ' + r.netError;
  var e = r.body && r.body.error;
  return 'HTTP ' + r.code + ': ' + (e ? (e.message || e.status) : '応答なし');
}

/** API エラーを分類して日本語の説明を付ける */
function classifyAiError_(r) {
  var msg = errText_(r);
  var low = msg.toLowerCase();
  if (r.code === 429) return { kind: 'rate', msg: msg };
  if (/api key not valid|api_key_invalid|permission_denied|unauthenticated|incorrect api key/.test(low) || r.code === 401 || r.code === 403) {
    return { kind: 'key', msg: 'APIキーが無効か、権限がありません（メニュー「② Gemini APIキーを設定」でキーを貼り直してください）: ' + msg };
  }
  if (r.code === 404 || /not found|is not supported|no longer available|deprecated/.test(low)) return { kind: 'model', msg: msg };
  if (r.code === 400 && /schema|response_schema|responseschema|too many states|nesting|enum|property/.test(low)) return { kind: 'schema', msg: msg };
  if (r.code === 400 && /location is not supported|user location/.test(low)) return { kind: 'region', msg: 'この地域では Gemini API の無料枠が使えません: ' + msg };
  if (r.code === 500 || r.code === 503 || r.code === 0) return { kind: 'temporary', msg: msg };
  return { kind: 'other', msg: msg };
}

// 戻り値: { json: OpenAI 形式の応答 or { error }, rateLimited }
function callAi_(openaiRequest, settings, provider) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty(provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY');
  if (!key) return { json: { error: { message: (provider === 'openai' ? 'OpenAI' : 'Gemini') + ' APIキーが未設定（メニュー「節約ボット」→ APIキーを設定）' } } };

  if (provider === 'openai') {
    for (var a = 0; a < 2; a++) {
      var r = postJson_('https://api.openai.com/v1/chat/completions', { Authorization: 'Bearer ' + key }, openaiRequest);
      if (r.code >= 200 && r.code < 300) return { json: r.body };
      var c = classifyAiError_(r);
      if (c.kind === 'rate') return { rateLimited: true, json: null };
      if (c.kind === 'temporary' && a === 0) { Utilities.sleep(5000); continue; }
      return { json: { error: { message: c.msg } } };
    }
  }

  var headers = { 'x-goog-api-key': key };
  var useSchema = props.getProperty('GEMINI_NO_SCHEMA') !== '1';
  var models = geminiModels_(settings);
  var lastMsg = '';
  var tries = 0;
  for (var i = 0; i < models.length && tries < 8; i++) {
    var model = models[i];
    for (var attempt = 0; attempt < 3 && tries < 8; attempt++) {
      tries++;
      var payload = L.toGeminiRequest(openaiRequest, settings);
      if (!useSchema) delete payload.generationConfig.responseSchema;
      var res = postJson_(L.geminiEndpoint(model), headers, payload);
      if (res.code >= 200 && res.code < 300) {
        if (props.getProperty('GEMINI_MODEL_OK') !== model) props.setProperty('GEMINI_MODEL_OK', model);
        return { json: L.geminiToChatResponse(res.body, model) };
      }
      var cls = classifyAiError_(res);
      lastMsg = cls.msg;
      if (cls.kind === 'rate') return { rateLimited: true, json: null };
      if (cls.kind === 'schema' && useSchema) {
        // 応答形式の指定が受け付けられない → 指定なし（JSON 出力のみ）で再試行。形式はプログラム側で検証する
        useSchema = false;
        props.setProperty('GEMINI_NO_SCHEMA', '1');
        continue;
      }
      if (cls.kind === 'temporary' && attempt === 0) { Utilities.sleep(5000); continue; }
      break; // model → 次のモデル / key・region・other → 終了
    }
    if (!/HTTP 404|not found|is not supported|no longer available|deprecated/i.test(lastMsg)) break;
  }
  return { json: { error: { message: lastMsg || 'AIサーバーが一時的に利用できない' } } };
}

// ---------------- 診断 ----------------
// メニュー「診断」：APIキー・モデル・応答形式を実際に 1 回だけ試し、原因をそのまま表示する
function diagnose() {
  var lines = [];
  var settings = L.loadSettings(L.fromRows(readSheet_('settings'))).settings;
  var props = PropertiesService.getScriptProperties();
  var provider = settings.ai_provider === 'openai' ? 'openai' : 'gemini';
  lines.push('AI: ' + provider + ' / 設定モデル: ' + (provider === 'openai' ? settings.openai_model : settings.gemini_model) +
    ' / 動作確認済みモデル: ' + (props.getProperty('GEMINI_MODEL_OK') || 'なし') + ' / 形式指定: ' + (props.getProperty('GEMINI_NO_SCHEMA') === '1' ? 'オフ' : 'オン'));
  var keyName = provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
  var key = props.getProperty(keyName);
  lines.push('APIキー: ' + (key ? '設定済み（末尾 ' + key.slice(-4) + '、' + key.length + '文字）' : '未設定'));
  if (key) {
    var req = L.buildExtractionRequest({
      item: { title: '診断テスト', link: 'https://example.com/test', source_name: '診断', source_trust: 'media', genre: 'other' },
      sourceText: 'テスト社は「テスト還元祭」を12月31日まで実施する。期間中、決済額の10%をテストポイントで還元する。付与上限は500ポイント。',
      links: [], settings: settings, today: L.jstDate(new Date()),
    });
    var r = callAi_(req, settings, provider);
    if (r.rateLimited) lines.push('AI呼び出し: 回数制限（HTTP 429）。無料枠の上限に達しています。時間をおけば自動で再開します。');
    else {
      var parsed = L.parseChatResponse(r.json);
      lines.push('AI呼び出し: ' + (parsed.ok ? '成功' : '失敗 → ' + parsed.error));
      if (parsed.ok) {
        var v = L.validateExtraction(parsed.data, { sourceText: req.messages[1].content, allowedUrls: [], articleUrl: 'https://example.com/test' });
        lines.push('抽出結果の検証: ' + (v.critical ? 'NG' : 'OK') + (v.issues.length ? '（' + v.issues.slice(0, 2).join(' / ') + '）' : ''));
        var rw = (parsed.data.rewards || [])[0] || {};
        lines.push('AIの抽出内容: キャンペーン名=' + parsed.data.campaign_name + ' / 還元率=' + rw.rate_percent + ' / 上限=' + rw.cap_yen +
          ' / 引用=「' + String(rw.evidence || '').slice(0, 80) + '」');
      }
      lines.push('使用モデル: ' + (props.getProperty('GEMINI_MODEL_OK') || '-') + ' / 形式指定: ' + (props.getProperty('GEMINI_NO_SCHEMA') === '1' ? 'オフ' : 'オン'));
    }
  }
  var items = L.fromRows(readSheet_('items'));
  var counts = {};
  items.forEach(function (it) { counts[it.status] = (counts[it.status] || 0) + 1; });
  lines.push('件数: ' + Object.keys(counts).map(function (k) { return k + ' ' + counts[k]; }).join('、'));
  var errMsgs = {};
  items.filter(function (it) { return it.status === 'エラー' && it.error_message; }).forEach(function (it) {
    var m = String(it.error_message).slice(0, 120); errMsgs[m] = (errMsgs[m] || 0) + 1;
  });
  Object.keys(errMsgs).slice(0, 3).forEach(function (m) { lines.push('エラー行の理由（' + errMsgs[m] + '件）: ' + m); });
  var errs = L.fromRows(readSheet_('errors')).slice(-3);
  errs.forEach(function (e) { lines.push('最近のerrors: [' + e.workflow + '/' + e.stage + '] ' + String(e.message).slice(0, 120)); });
  var cost = L.fromRows(readSheet_('cost_log'));
  var allowance = L.budgetAllowance(cost, L.jstMonth(new Date()), settings, L.jstDate(new Date()), provider);
  lines.push('今日のAI評価: ' + allowance.calls_today + '件 / 上限 ' + settings.ai_daily_max_items + '件 → 今回評価できる件数: ' + allowance.max_items);
  var limits = L.fromRows(readSheet_('errors')).filter(function (e) { return e.stage === 'ai_limit' && String(e.timestamp).slice(0, 10) === L.jstDate(new Date()); });
  if (limits.length) lines.push('今日の繰り越し: ' + limits.length + '回（' + String(limits[limits.length - 1].message).slice(0, 60) + '）');
  var triggers = ScriptApp.getProjectTriggers().filter(function (t) { return HANDLERS.indexOf(t.getHandlerFunction()) >= 0; }).length;
  lines.push('自動実行: ' + (triggers ? 'オン' : 'オフ（メニュー「自動実行を開始」）'));
  return lines.join('\n');
}

function menuDiagnose() {
  SpreadsheetApp.getUi().alert('診断結果（この文章をそのままコピーして相談できます）\n\n' + diagnose());
}

// 無料枠向けのおすすめ値（費用 0 円のため件数を増やし、収集量を減らして評価が追いつくようにする）
var FREE_TIER_SETTINGS = { ai_daily_max_items: 150, max_items_per_run: 15, backlog_days: 4 };
var FREE_TIER_SOURCE_MAX = { prtimes_all: 5, ktai_watch: 6, travel_watch: 4, impress_watch: 4, itmedia_mobile: 6, itmedia_business: 3, kakaku_mag: 3, jgrants: 3 };

function applyFreeTierSettings() {
  var changes = [];
  var settingsRows = readSheet_('settings');
  var upd = [];
  Object.keys(FREE_TIER_SETTINGS).forEach(function (k) {
    var row = settingsRows.filter(function (r) { return String(r.key) === k; })[0];
    if (row && String(row.value) !== String(FREE_TIER_SETTINGS[k])) {
      upd.push({ key: k, value: FREE_TIER_SETTINGS[k] });
      changes.push(k + ': ' + row.value + ' → ' + FREE_TIER_SETTINGS[k]);
    }
  });
  updateRows_('settings', 'key', upd);
  var srcUpd = [];
  readSheet_('sources').forEach(function (r) {
    var v = FREE_TIER_SOURCE_MAX[r.source_id];
    if (v !== undefined && Number(r.max_items) > v) { srcUpd.push({ source_id: r.source_id, max_items: v }); changes.push(r.source_id + ' の取得上限: ' + r.max_items + ' → ' + v); }
  });
  updateRows_('sources', 'source_id', srcUpd);
  // 自動実行中なら、AI 分析を 1 時間ごとにし直す
  if (ScriptApp.getProjectTriggers().some(function (t) { return HANDLERS.indexOf(t.getHandlerFunction()) >= 0; })) {
    removeTriggers_();
    ScriptApp.newTrigger('runCollect').timeBased().everyHours(2).create();
    ScriptApp.newTrigger('runAnalyze').timeBased().everyHours(1).create();
    ScriptApp.newTrigger('runApproval').timeBased().atHour(7).nearMinute(10).everyDays(1).inTimezone('Asia/Tokyo').create();
    changes.push('AI分析の自動実行: 1時間ごと');
  }
  return changes;
}

function menuApplyFreeTierSettings() {
  var c = applyFreeTierSettings();
  SpreadsheetApp.getUi().alert(c.length ? 'おすすめ設定を適用しました。\n' + c.join('\n') : 'すでにおすすめ設定です。');
}

/** エラーになった行を「未評価」に戻し、すぐ再評価できるようにする */
function menuRetryErrors() {
  var items = L.fromRows(readSheet_('items')).filter(function (r) { return r.status === 'エラー'; });
  var now = L.toJstIso(new Date());
  updateRows_('items', 'item_id', items.map(function (r) { return { item_id: r.item_id, status: '未評価', retry_count: 0, error_message: '', updated_at: now }; }));
  SpreadsheetApp.getUi().alert(items.length + '件を「未評価」に戻しました。「今すぐAI分析」で再評価できます。');
}

// ---------------- シート ----------------
function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('シート「' + name + '」がありません。メニュー「節約ボット」→「① 初期設定」を実行してください');
  return sh;
}

function header_(sh) {
  var lastCol = sh.getLastColumn();
  if (lastCol < 1) return [];
  return sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
}

/** シートを読み、見出しをキーにしたオブジェクトの配列にする（日付セルは日本時間の文字列に変換） */
function readSheet_(name) {
  var sh = sheet_(name);
  var lastRow = sh.getLastRow();
  var header = header_(sh);
  if (lastRow < 2 || header.length === 0) return [];
  var values = sh.getRange(2, 1, lastRow - 1, header.length).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var v = values[i];
    if (v.every(function (c) { return c === '' || c === null; })) continue;
    var o = { row_number: i + 2 };
    for (var j = 0; j < header.length; j++) {
      if (!header[j]) continue;
      var c = v[j];
      if (Object.prototype.toString.call(c) === '[object Date]') c = isNaN(c.getTime()) ? '' : L.toJstIso(new Date(c.getTime()));
      o[header[j]] = c;
    }
    rows.push(o);
  }
  return rows;
}

/** セルに書く値：数式・日付への自動変換を防ぐ（先頭に ' を付けると文字列として保存される） */
function cell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'object') v = JSON.stringify(v);
  var s = String(v);
  if (/^[=+\-@']/.test(s) || /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s) || /^\d+[\/:]\d+/.test(s)) return "'" + s;
  return s;
}

function appendRows_(name, rows) {
  if (!rows || rows.length === 0) return;
  var sh = sheet_(name);
  var header = header_(sh);
  var values = rows.map(function (r) { return header.map(function (h) { return h in r ? cell_(r[h]) : ''; }); });
  sh.getRange(sh.getLastRow() + 1, 1, values.length, header.length).setValues(values);
}

/** key 列が一致する行の、渡された列だけを更新する（渡していない列は人間の編集を保持） */
function updateRows_(name, key, rows) {
  if (!rows || rows.length === 0) return;
  var sh = sheet_(name);
  var header = header_(sh);
  var keyCol = header.indexOf(key);
  if (keyCol < 0) throw new Error('シート「' + name + '」に列「' + key + '」がありません');
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return;
  var keys = sh.getRange(2, keyCol + 1, lastRow - 1, 1).getValues().map(function (r) { return String(r[0]); });
  rows.forEach(function (r) {
    var idx = keys.indexOf(String(r[key]));
    if (idx < 0) return;
    var range = sh.getRange(idx + 2, 1, 1, header.length);
    var cur = range.getValues()[0];
    var changed = false;
    header.forEach(function (h, j) {
      if (h === key || !(h in r) || r[h] === undefined || r[h] === null) return;
      cur[j] = cell_(r[h]); changed = true;
    });
    if (changed) range.setValues([cur]);
  });
}

// ---------------- 初期設定 ----------------
// 不足しているシート・見出し・設定キー・情報源を追加する。既存のデータは削除・上書きしない。
function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var log = [];
  Object.keys(L.SHEETS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) { sh = ss.insertSheet(name); log.push('シート作成: ' + name); }
    var want = L.SHEETS[name];
    var cur = header_(sh).filter(String);
    if (cur.length === 0) sh.getRange(1, 1, 1, want.length).setValues([want]);
    else {
      var missing = want.filter(function (h) { return cur.indexOf(h) < 0; });
      if (missing.length) { sh.getRange(1, cur.length + 1, 1, missing.length).setValues([missing]); log.push(name + ' に列を追加: ' + missing.join(', ')); }
    }
    sh.setFrozenRows(1);
  });
  // 設定キーの不足分（既存の値は変更しない）
  var have = readSheet_('settings').map(function (r) { return String(r.key); });
  var addSettings = __SETUP.settings.filter(function (r) { return have.indexOf(r[0]) < 0; });
  if (addSettings.length) {
    appendRows_('settings', addSettings.map(function (r) { return { key: r[0], value: r[1], description: r[2] }; }));
    log.push('設定を追加: ' + addSettings.map(function (r) { return r[0]; }).join(', '));
  }
  // 情報源（sources が空のときだけ初期値を入れる）
  if (readSheet_('sources').length === 0) { appendRows_('sources', __SETUP.sources); log.push('情報源を ' + __SETUP.sources.length + ' 件登録'); }
  // ステータスのプルダウン
  var items = ss.getSheetByName('items');
  var statusCol = header_(items).indexOf('status') + 1;
  if (statusCol > 0) {
    var rule = SpreadsheetApp.newDataValidation().requireValueInList(L.ALL_STATUSES, true).setAllowInvalid(false).build();
    items.getRange(2, statusCol, Math.max(items.getMaxRows() - 1, 1), 1).setDataValidation(rule);
  }
  // 承認作業用ビュー
  Object.keys(__SETUP.views).forEach(function (name) {
    var v = __SETUP.views[name];
    var sh = ss.getSheetByName(name);
    if (!sh) { sh = ss.insertSheet(name); log.push('ビュー作成: ' + name); }
    sh.getRange(1, 1, 1, v.header.length).setValues([v.header]);
    sh.getRange(2, 1).setFormula(v.formula);
    sh.setFrozenRows(1);
  });
  if (log.length === 0) log.push('追加が必要なものはありませんでした');
  return log;
}
