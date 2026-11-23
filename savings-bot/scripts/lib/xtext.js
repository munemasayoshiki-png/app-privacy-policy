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
