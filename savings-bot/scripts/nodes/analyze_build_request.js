'use strict';
// Workflow B / Build AI Request：本文抽出と OpenAI リクエスト作成
// 入力: Fetch Page の出力（Robots Decision と 1:1）/ 参照: Robots Decision, Read Settings
// 出力: { ...前段, source_text, links, page_status, openai_request, skip_ai }

function run(ctx, L) {
  const prev = ctx.node('Robots Decision');
  const responses = ctx.input;
  if (prev.length !== responses.length) throw new Error(`Robots Decision(${prev.length})とFetch Page(${responses.length})の件数が一致しない`);
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const today = L.jstDate(ctx.now);
  return prev.map((p, i) => {
    const item = p.item;
    let pageText = '';
    let links = [];
    let pageStatus = '';
    if (p.url) {
      const res = L.httpResult(responses[i]);
      if (res.ok) {
        if (/api\.jgrants-portal\.go\.jp/.test(p.url)) {
          pageText = L.jgrantsDetailToText(res.body, settings.source_text_max_chars);
        } else {
          pageText = L.htmlToText(res.body, settings.source_text_max_chars);
          links = L.extractLinks(res.body, p.url, 80);
        }
        pageStatus = pageText ? '本文取得' : '本文抽出失敗';
      } else {
        pageStatus = `本文取得失敗(${res.error})`;
      }
    } else {
      pageStatus = `本文未取得(${p.page_robots_reason})`;
    }
    // フィードの説明文も本文の一部として扱う（取得できなかった場合のフォールバック）
    const parts = [`タイトル: ${item.title}`];
    if (item.description) parts.push(`フィード要約: ${item.description}`);
    if (pageText) parts.push(`本文:\n${pageText}`);
    const sourceText = parts.join('\n').slice(0, settings.source_text_max_chars + 2000);
    const tooShort = L.normalizeForMatch(sourceText).length < 40;
    const req = tooShort ? null : L.buildExtractionRequest({ item, sourceText, links, settings, today });
    return Object.assign({}, p, {
      source_text: sourceText,
      links,
      page_status: pageStatus,
      page_fetched: !!pageText,
      skip_ai: tooShort,
      skip_reason: tooShort ? '評価に必要な本文がない' : '',
      openai_request: req,
      url: '',
    });
  });
}

module.exports = { run };
