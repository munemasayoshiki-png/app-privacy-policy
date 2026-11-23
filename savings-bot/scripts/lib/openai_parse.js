'use strict';
// OpenAI Chat Completions のレスポンス解析（プロンプトを含まない軽量モジュール）

const { safeJsonParse } = require('./util');

/**
 * HTTP Request ノードの出力を解析。
 * @returns {{ ok, data, usage, model, error }}
 */
function parseChatResponse(resp) {
  if (!resp || typeof resp !== 'object') return { ok: false, error: 'OpenAIの応答が空', usage: null };
  if (resp.error) {
    const e = resp.error;
    const msg = typeof e === 'string' ? e : (e.message || JSON.stringify(e).slice(0, 300));
    return { ok: false, error: `OpenAI APIエラー: ${msg}`, usage: null };
  }
  const usage = resp.usage || null;
  const choice = Array.isArray(resp.choices) ? resp.choices[0] : null;
  if (!choice || !choice.message) return { ok: false, error: 'OpenAIの応答にchoicesがない', usage };
  if (choice.message.refusal) return { ok: false, error: `AIが回答を拒否: ${choice.message.refusal}`, usage };
  if (choice.finish_reason === 'length') return { ok: false, error: '出力がトークン上限で途切れた（max_completion_tokensを増やす）', usage };
  const data = safeJsonParse(choice.message.content, null);
  if (!data || typeof data !== 'object') return { ok: false, error: 'AI出力のJSONが不正', usage };
  return { ok: true, data, usage, model: resp.model || '' };
}

module.exports = { parseChatResponse };
