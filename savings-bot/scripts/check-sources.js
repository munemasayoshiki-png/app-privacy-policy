'use strict';
// 情報源の実取得テスト（ネットワークが必要）
// 使い方: NODE_USE_ENV_PROXY=1 node scripts/check-sources.js [--json]
// 各情報源について robots.txt・HTTP ステータス・解析件数・キーワード通過件数を表示する。
// 記事本文は保存しない（集計値のみ）。

const L = require('./lib');
const { sources } = require('../config/sources.json');

const UA = L.DEFAULT_SETTINGS.user_agent;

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

async function checkSource(src) {
  const r = { source_id: src.source_id, enabled: src.enabled, url: src.url };
  const robots = await get(`${L.originOf(src.url)}/robots.txt`);
  const feedDecision = L.decideFromResponse(robots.status, robots.body, L.pathWithQuery(src.url), UA);
  r.robots = feedDecision.reason;
  if (!feedDecision.allowed) { r.result = 'NG(robots)'; return r; }
  const res = await get(src.url);
  r.http = res.status || res.error;
  if (res.status !== 200) { r.result = 'NG(HTTP)'; return r; }
  const parsed = src.type === 'jgrants' ? L.parseJgrants(res.body) : L.parseFeed(res.body);
  r.format = parsed.format;
  r.items = parsed.items.length;
  r.keyword_pass = parsed.items.filter((it) => L.keywordFilter(`${it.title} ${it.description}`, src.include_keywords, src.exclude_keywords).pass).length;
  r.with_date = parsed.items.filter((it) => it.published_at).length;
  // 記事ページの robots 判定（先頭の記事で確認）
  const first = parsed.items.find((it) => it.fetch_url || it.link);
  if (first) {
    const target = first.fetch_url || first.link;
    const rb = L.originOf(target) === L.originOf(src.url) ? robots : await get(`${L.originOf(target)}/robots.txt`);
    r.article_robots = L.decideFromResponse(rb.status, rb.body, L.pathWithQuery(target), UA).reason;
  }
  r.result = parsed.items.length > 0 ? 'OK' : `NG(${parsed.error})`;
  return r;
}

(async () => {
  const results = [];
  for (const s of sources) {
    results.push(await checkSource(s));
    await new Promise((r) => setTimeout(r, 1000)); // 連続アクセスを避ける
  }
  if (process.argv.includes('--json')) console.log(JSON.stringify({ checked_at: L.toJstIso(new Date()), results }, null, 2));
  else console.table(results);
  if (results.some((r) => r.enabled === 'TRUE' && r.result !== 'OK')) process.exitCode = 1;
})();
