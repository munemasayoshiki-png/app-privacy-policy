'use strict';
// 実際の情報源で Workflow A と Workflow B の前半（robots.txt 確認・本文抽出）を AI なしで試す。
// OpenAI は呼ばないので費用はかからない。記事本文は保存せず、件数・文字数・リンク数などの集計だけを表示する。
// 使い方: NODE_USE_ENV_PROXY=1 node scripts/dry-run.js [記事ページを確認する最大件数=10]

const L = require('./lib');
const { sources } = require('../config/sources.json');

const UA = L.DEFAULT_SETTINGS.user_agent;
const robotsCache = new Map();

async function get(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: ctrl.signal });
    return { status: res.status, body: await res.text() };
  } catch (e) {
    return { status: 0, body: '', error: e.message };
  } finally { clearTimeout(t); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function allowed(url) {
  const origin = L.originOf(url);
  if (!robotsCache.has(origin)) robotsCache.set(origin, await get(`${origin}/robots.txt`));
  const r = robotsCache.get(origin);
  return L.decideFromResponse(r.status, r.body, L.pathWithQuery(url), UA);
}

(async () => {
  const maxPages = Number(process.argv[2] || 10);
  const now = new Date();
  const today = L.jstDate(now);
  const candidates = [];
  for (const src of sources.filter((s) => s.enabled === 'TRUE')) {
    const res = await get(src.url);
    await sleep(1000);
    if (res.status !== 200) { console.log(`NG ${src.source_id}: HTTP ${res.status || res.error}`); continue; }
    const parsed = src.type === 'jgrants' ? L.parseJgrants(res.body) : L.parseFeed(res.body);
    let n = 0;
    for (const it of parsed.items) {
      if (!L.keywordFilter(`${it.title} ${it.description}`, src.include_keywords, src.exclude_keywords).pass) continue;
      const pub = it.published_at ? it.published_at.slice(0, 10) : '';
      if (pub && L.daysBetweenYmd(pub, today) > Number(src.max_age_days || 21)) continue;
      if (it.end_date && it.end_date < today) continue;
      if (!it.link || n >= Number(src.max_items || 30)) continue;
      n++;
      candidates.push(Object.assign({}, it, { source_id: src.source_id, source_trust: src.trust, genre: L.guessGenre(`${it.title} ${it.description}`, src.genre_default) }));
    }
  }
  const { kept, duplicates } = L.dedupItems(candidates, [], {});
  console.log(`\n候補 ${candidates.length} 件 → 重複除外後 ${kept.length} 件（重複 ${duplicates.length} 件）`);
  const bySource = {};
  for (const k of kept) bySource[k.source_id] = (bySource[k.source_id] || 0) + 1;
  console.table(bySource);

  console.log(`\n記事ページの確認（最大 ${maxPages} 件、AI なし）`);
  const rows = [];
  for (const it of kept.slice(0, maxPages)) {
    const target = it.fetch_url || it.link;
    const dec = await allowed(target);
    const row = { source: it.source_id, genre: it.genre, title: it.title.slice(0, 28), robots: dec.allowed ? 'OK' : '禁止' };
    if (dec.allowed) {
      const page = await get(target);
      await sleep(1500);
      const isApi = /api\.jgrants-portal\.go\.jp/.test(target);
      const text = isApi ? L.jgrantsDetailToText(page.body, 12000) : L.htmlToText(page.body, 12000);
      const links = isApi ? [] : L.extractLinks(page.body, target, 80);
      const external = links.filter((l) => !L.sameSite(l.url, target));
      Object.assign(row, { http: page.status, chars: text.length, links: links.length, external: external.length,
        amounts: L.numbersIn(text).size });
    }
    rows.push(row);
  }
  console.table(rows);
})();
