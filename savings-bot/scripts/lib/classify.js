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
