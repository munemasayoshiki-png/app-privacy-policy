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
