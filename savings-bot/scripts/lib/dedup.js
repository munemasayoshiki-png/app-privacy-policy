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
