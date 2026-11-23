'use strict';
// HTML → テキスト変換とリンク抽出（正規表現ベース。外部ライブラリ不要）

const { isHttpUrl } = require('./url');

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
    try { href = new URL(href, baseUrl).toString(); } catch (e) { continue; }
    if (!isHttpUrl(href) || seen.has(href)) continue;
    seen.add(href);
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 80);
    out.push({ url: href, text });
    if (limit && out.length >= limit) break;
  }
  return out;
}

module.exports = { decodeEntities, htmlToText, extractTitle, extractLinks };
