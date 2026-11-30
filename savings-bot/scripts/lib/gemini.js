'use strict';
// Google Gemini API（generateContent）用の変換。
// buildExtractionRequest() が作る OpenAI 形式のリクエストを Gemini 形式に変換し、
// Gemini の応答を OpenAI 形式（choices / usage）に変換する。
// これにより検証・採点などの後段の処理は AI の提供元に関係なく同じコードで動く。

/**
 * JSON Schema（OpenAI Structured Outputs 用）を Gemini の responseSchema（OpenAPI サブセット）に変換。
 * - type: ["string","null"] → { type: "STRING", nullable: true }
 * - additionalProperties / strict / name は Gemini 非対応のため除去
 */
function toGeminiSchema(s) {
  if (!s || typeof s !== 'object') return s;
  const out = {};
  let type = s.type;
  if (Array.isArray(type)) {
    const nonNull = type.filter((t) => t !== 'null');
    if (type.includes('null')) out.nullable = true;
    type = nonNull[0];
  }
  if (type) out.type = String(type).toUpperCase();
  if (s.enum) out.enum = s.enum.slice();
  if (s.description) out.description = s.description;
  if (s.properties) {
    out.properties = {};
    for (const [k, v] of Object.entries(s.properties)) out.properties[k] = toGeminiSchema(v);
    out.propertyOrdering = Object.keys(s.properties);
  }
  if (s.required) out.required = s.required.slice();
  if (s.items) out.items = toGeminiSchema(s.items);
  return out;
}

/** OpenAI 形式のリクエスト → Gemini generateContent のリクエスト本文 */
function toGeminiRequest(openaiBody, settings) {
  const sys = (openaiBody.messages || []).filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const user = (openaiBody.messages || []).filter((m) => m.role === 'user').map((m) => ({ role: 'user', parts: [{ text: m.content }] }));
  const schema = openaiBody.response_format && openaiBody.response_format.json_schema && openaiBody.response_format.json_schema.schema;
  const body = {
    systemInstruction: { parts: [{ text: sys }] },
    contents: user,
    generationConfig: {
      temperature: 0,
      maxOutputTokens: (settings && settings.openai_max_completion_tokens) || openaiBody.max_completion_tokens || 6000,
      responseMimeType: 'application/json',
    },
  };
  if (schema) body.generationConfig.responseSchema = toGeminiSchema(schema);
  return body;
}

function geminiEndpoint(model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

/** Gemini の応答 → OpenAI Chat Completions 形式（parseChatResponse にそのまま渡せる） */
function geminiToChatResponse(resp, model) {
  if (!resp || typeof resp !== 'object') return { error: { message: 'Geminiの応答が空' } };
  if (resp.error) return { error: { message: `Gemini: ${resp.error.message || resp.error.status || JSON.stringify(resp.error).slice(0, 200)}` } };
  const um = resp.usageMetadata || {};
  const usage = {
    prompt_tokens: um.promptTokenCount || 0,
    completion_tokens: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0),
    total_tokens: um.totalTokenCount || 0,
  };
  if (resp.promptFeedback && resp.promptFeedback.blockReason) {
    return { choices: [{ finish_reason: 'stop', message: { content: null, refusal: `入力がブロックされた: ${resp.promptFeedback.blockReason}` } }], usage, model };
  }
  const c = Array.isArray(resp.candidates) ? resp.candidates[0] : null;
  if (!c) return { error: { message: 'Geminiの応答に候補がない' }, usage };
  const text = ((c.content && c.content.parts) || []).map((p) => p.text || '').join('');
  const reason = c.finishReason || '';
  if (reason === 'MAX_TOKENS') return { choices: [{ finish_reason: 'length', message: { content: text } }], usage, model };
  if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].includes(reason)) {
    return { choices: [{ finish_reason: 'stop', message: { content: null, refusal: `出力が停止された: ${reason}` } }], usage, model };
  }
  return { choices: [{ finish_reason: 'stop', message: { content: text, refusal: null } }], usage, model: resp.modelVersion || model };
}

module.exports = { toGeminiSchema, toGeminiRequest, geminiEndpoint, geminiToChatResponse };
