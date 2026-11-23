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
