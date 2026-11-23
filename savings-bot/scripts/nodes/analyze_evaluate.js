'use strict';
// Workflow B / Validate Extraction：AI 出力の検証と公式 URL の決定
// 入力: OpenAI Extract の出力（Build AI Request と 1:1）/ 参照: Build AI Request
// 出力: { ...前段（openai_request は除去）, ai_ok, ai_error, extraction, issues, usage, official_url, official_mode, url: 公式 robots.txt or '' }

const PRIMARY_TRUST = ['official', 'primary_company'];

function run(ctx, L) {
  const prev = ctx.node('Build AI Request');
  const responses = ctx.input;
  if (prev.length !== responses.length) throw new Error(`Build AI Request(${prev.length})とOpenAI Extract(${responses.length})の件数が一致しない`);
  const today = L.jstDate(ctx.now);
  return prev.map((p, i) => {
    const o = Object.assign({}, p);
    delete o.openai_request;
    o.url = '';
    if (p.skip_ai) {
      Object.assign(o, { ai_ok: false, ai_error: p.skip_reason, extraction: null, issues: [], usage: null, official_mode: 'none' });
      return o;
    }
    const parsed = L.parseChatResponse(responses[i]);
    o.usage = parsed.usage;
    o.model = parsed.model || (p.openai_request && p.openai_request.model) || '';
    if (!parsed.ok) {
      Object.assign(o, { ai_ok: false, ai_error: parsed.error, extraction: null, issues: [], official_mode: 'none' });
      return o;
    }
    const v = L.validateExtraction(parsed.data, {
      sourceText: p.source_text,
      allowedUrls: (p.links || []).map((l) => l.url),
      articleUrl: p.item.link,
      today,
    });
    Object.assign(o, { ai_ok: true, ai_error: '', extraction: v.data, issues: v.issues, critical: v.critical });
    // 公式情報の確認方法を決める
    const trust = p.item.source_trust;
    const d = v.data || {};
    if (PRIMARY_TRUST.includes(trust)) {
      // 一次情報（企業の発表・官公庁）。本文の根拠検証が通っていれば公式確認済みとみなす
      o.official_url = d.official_url || p.item.link;
      o.official_mode = p.page_fetched || trust === 'official' ? 'primary' : 'primary_feed_only';
    } else if (d.official_url && !L.sameSite(d.official_url, p.item.link)) {
      o.official_url = d.official_url;
      o.official_mode = 'fetch';
      o.url = `${L.originOf(d.official_url)}/robots.txt`;
    } else {
      o.official_url = d.official_url || '';
      o.official_mode = 'none';
    }
    return o;
  });
}

module.exports = { run };
