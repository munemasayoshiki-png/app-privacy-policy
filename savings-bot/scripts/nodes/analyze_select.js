'use strict';
// Workflow B / Select Targets：未評価の行を選び、予算内の件数に絞る
// 入力: Read Items / 参照: Read Settings, Read Cost Log
// 出力: 対象ごとに { item, url: robots.txt の URL, user_agent }

function run(ctx, L) {
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const costRows = L.fromRows(ctx.node('Read Cost Log'));
  const month = L.jstMonth(ctx.now);
  const budget = L.budgetAllowance(costRows, month, settings);
  const rows = L.fromRows(ctx.input).filter((r) => r.item_id && r.status === L.STATUS.NEW);
  rows.sort((a, b) => String(b.published_at || b.fetched_at || '').localeCompare(String(a.published_at || a.fetched_at || '')));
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
