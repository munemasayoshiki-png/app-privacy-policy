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
