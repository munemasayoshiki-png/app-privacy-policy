'use strict';
// 共通 / Robots Decision：robots.txt の結果から取得可否を決める
// 入力: robots.txt 取得結果（前段 Code ノードと 1:1）
// 参照: options.prev（前段ノード名）、options.urlField（取得したい URL のフィールド名）
// 出力: 前段の json に { robots_allowed, robots_reason, url: 取得 URL or '' } を加えたもの

function run(ctx, L, options) {
  const prev = ctx.node(options.prev);
  const responses = ctx.input;
  if (prev.length !== responses.length) throw new Error(`${options.prev}(${prev.length})と robots 取得(${responses.length})の件数が一致しない`);
  return prev.map((p, i) => {
    const target = p[options.urlField];
    const o = Object.assign({}, p);
    if (!L.isHttpUrl(target) || !L.isHttpUrl(p.url)) {
      Object.assign(o, { [`${options.prefix}_robots_allowed`]: false, [`${options.prefix}_robots_reason`]: '取得対象URLなし', url: '' });
      return o;
    }
    const res = L.httpResult(responses[i]);
    const decision = L.decideFromResponse(res.status, res.body, L.pathWithQuery(target), p.user_agent);
    Object.assign(o, {
      [`${options.prefix}_robots_allowed`]: decision.allowed,
      [`${options.prefix}_robots_reason`]: decision.reason,
      url: decision.allowed ? target : '',
    });
    return o;
  });
}

module.exports = { run };
