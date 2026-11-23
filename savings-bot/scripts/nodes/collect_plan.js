'use strict';
// Workflow A / Plan Fetch：取得対象の情報源を決める
// 入力: Read Sources の行 / 参照: Read Settings
// 出力: 情報源ごとに 1 件 { ...source, url, user_agent }

function run(ctx, L) {
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const now = ctx.now;
  const out = [];
  for (const src of L.fromRows(ctx.input)) {
    if (!src.source_id || !L.toBool(src.enabled)) continue;
    const interval = L.toNum(src.fetch_interval_hours, 0);
    const last = L.parseDate(src.last_fetched_at);
    if (interval > 0 && last && (now.getTime() - last.getTime()) < interval * 3600 * 1000 * 0.95) continue;
    const typeOk = ['rss', 'jgrants'].includes(String(src.type || '').toLowerCase());
    out.push(Object.assign({}, src, {
      // 不正な情報源は URL を空にして HTTP ノードで失敗させ、Parse で記録する
      url: typeOk && L.isHttpUrl(src.url) ? src.url : '',
      plan_error: typeOk ? (L.isHttpUrl(src.url) ? '' : 'URLが不正') : `未対応のtype: ${src.type}`,
      user_agent: settings.user_agent,
    }));
  }
  return out;
}

module.exports = { run };
