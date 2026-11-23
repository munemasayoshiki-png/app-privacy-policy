'use strict';
// robots.txt の解析と許可判定（RFC 9309 準拠の最長一致。* と $ に対応）

function parseRobots(text) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  const lines = String(text || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      if (current) current.rules.push({ allow: key === 'allow', path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

function patternToRegex(path) {
  const anchored = path.endsWith('$');
  const body = (anchored ? path.slice(0, -1) : path)
    .replace(/[.+?^{}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp('^' + body + (anchored ? '$' : ''));
}

/**
 * path が userAgent に対して許可されるか。
 * 一致する UA グループがなければ * グループを使う。どちらもなければ許可。
 */
function isAllowed(groups, path, userAgent) {
  const ua = String(userAgent || '*').toLowerCase();
  let target = groups.filter((g) => g.agents.some((a) => a !== '*' && ua.includes(a)));
  if (target.length === 0) target = groups.filter((g) => g.agents.includes('*'));
  if (target.length === 0) return true;
  const rules = target.flatMap((g) => g.rules);
  let best = null;
  for (const r of rules) {
    if (r.path === '') { continue; } // "Disallow:" (空) は全許可
    if (patternToRegex(r.path).test(path)) {
      const len = r.path.length;
      if (!best || len > best.len || (len === best.len && r.allow)) best = { len, allow: r.allow };
    }
  }
  return best ? best.allow : true;
}

/**
 * HTTP 取得結果から判定する。
 * - 2xx: 内容に従う / 4xx: 制限なし（許可） / 5xx・取得失敗: 安全側で不許可
 */
function decideFromResponse(statusCode, body, path, userAgent) {
  const code = Number(statusCode);
  if (!code) return { allowed: false, reason: 'robots.txt取得失敗のため取得を見送り' };
  if (code >= 500) return { allowed: false, reason: `robots.txtがHTTP ${code}のため取得を見送り` };
  if (code >= 400) return { allowed: true, reason: `robots.txtなし(HTTP ${code})` };
  if (code >= 200 && code < 300) {
    const allowed = isAllowed(parseRobots(body), path, userAgent);
    return { allowed, reason: allowed ? 'robots.txtで許可' : 'robots.txtで禁止' };
  }
  return { allowed: false, reason: `robots.txtがHTTP ${code}` };
}

module.exports = { parseRobots, isAllowed, decideFromResponse };
