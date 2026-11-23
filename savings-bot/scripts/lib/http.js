'use strict';
// n8n HTTP Request ノード（fullResponse / neverError / continueRegularOutput）の出力を統一形式にする

function httpResult(json) {
  if (!json || typeof json !== 'object') return { ok: false, status: 0, body: '', error: 'HTTP応答なし', headers: {} };
  if (json.error && json.statusCode === undefined) {
    const e = json.error;
    const msg = typeof e === 'string' ? e : (e.message || e.description || JSON.stringify(e).slice(0, 300));
    return { ok: false, status: Number(e.httpCode || e.status || 0) || 0, body: '', error: `HTTP取得失敗: ${msg}`, headers: {} };
  }
  const status = Number(json.statusCode || 0);
  let body = json.body !== undefined ? json.body : json.data;
  if (body === undefined || body === null) body = '';
  if (typeof body !== 'string') body = JSON.stringify(body);
  const ok = status >= 200 && status < 300;
  return { ok, status, body, headers: json.headers || {}, error: ok ? '' : `HTTP ${status || '不明'}` };
}

module.exports = { httpResult };
