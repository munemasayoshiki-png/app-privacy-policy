'use strict';
// OpenAI Chat Completions API のリクエスト生成とレスポンス解析
// （n8n の HTTP Request ノード + OpenAI 認証情報で送信する）

const PROMPTS = require('./prompts_data');
const { parseChatResponse } = require('./openai_parse');

function fill(template, vars) {
  return template.replace(/\{\{(\w+)\}\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
}

function supportsReasoning(model) { return /^(gpt-5|o\d)/i.test(String(model || '')); }

/**
 * @param {object} p { item, sourceText, links: [{url,text}], settings, today }
 */
function buildExtractionRequest(p) {
  const s = p.settings;
  const linksText = (p.links || []).slice(0, 60).map((l) => `- ${l.url}${l.text ? ` （${l.text}）` : ''}`).join('\n') || '（なし）';
  const user = fill(PROMPTS.user, {
    today: p.today,
    title: p.item.title,
    article_url: p.item.link,
    published_at: p.item.published_at || '不明',
    source_name: p.item.source_name,
    source_trust: p.item.source_trust,
    genre_hint: p.item.genre,
    source_text: p.sourceText,
    links: linksText,
  });
  const body = {
    model: s.openai_model,
    messages: [
      { role: 'system', content: PROMPTS.system },
      { role: 'user', content: user },
    ],
    response_format: { type: 'json_schema', json_schema: PROMPTS.schema },
    max_completion_tokens: s.openai_max_completion_tokens,
  };
  if (supportsReasoning(s.openai_model) && s.openai_reasoning_effort) body.reasoning_effort = s.openai_reasoning_effort;
  else body.temperature = 0;
  return body;
}

module.exports = { buildExtractionRequest, parseChatResponse, fill, supportsReasoning };
