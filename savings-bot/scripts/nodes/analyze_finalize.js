'use strict';
// Workflow B / Finalize：公式ページ照合 → 採点 → 投稿案 → ステータス決定
// 入力: Fetch Official Page の出力（Official Robots Decision と 1:1）
// 参照: Official Robots Decision, Read Settings, Read Items
// 出力: _type = item_update | cost | error | run

function run(ctx, L, options) {
  const provider = (options && options.provider) || null;
  const prev = ctx.node('Official Robots Decision');
  const responses = ctx.input;
  if (prev.length !== responses.length) throw new Error(`Official Robots Decision(${prev.length})とFetch Official Page(${responses.length})の件数が一致しない`);
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const allItems = L.fromRows(ctx.node('Read Items'));
  const S = L.STATUS;
  const nowIso = L.toJstIso(ctx.now);
  const today = L.jstDate(ctx.now);
  const month = L.jstMonth(ctx.now);
  const out = [];
  let totalCost = 0;
  const counts = {};
  // 既に有効な同一キャンペーン（重複判定用）
  const activeCampaigns = new Map();
  for (const r of allItems) {
    if (r.campaign_key && [S.PENDING, S.APPROVED, S.POSTED, S.REVIEW].includes(r.status)) activeCampaigns.set(r.campaign_key, r.item_id);
  }

  prev.forEach((p, i) => {
    const item = p.item;
    const upd = { item_id: item.item_id, analyzed_at: nowIso, updated_at: nowIso, model: p.model || '' };

    // 費用記録（API 呼び出しがあった場合のみ）
    if (p.usage) {
      const c = L.estimateCost(p.usage, settings, provider || settings.ai_provider);
      totalCost += c.cost_jpy;
      out.push({ _type: 'cost', row: L.toRow('cost_log', Object.assign({ timestamp: nowIso, month, workflow: 'B_analyze', item_id: item.item_id, model: p.model || (provider === 'gemini' ? settings.gemini_model : settings.openai_model) }, c)) });
    }

    if (!p.ai_ok) {
      const retries = L.toNum(item.retry_count, 0) + 1;
      Object.assign(upd, { status: S.ERROR, error_message: p.ai_error, retry_count: retries, rank: '要確認' });
      out.push({ _type: 'error', row: L.toRow('errors', { timestamp: nowIso, workflow: 'B_analyze', stage: 'ai', source_id: item.source_id, item_id: item.item_id, message: p.ai_error, detail: p.page_status }) });
      out.push({ _type: 'item_update', row: L.toRow('items', upd, { partial: true }) });
      counts[S.ERROR] = (counts[S.ERROR] || 0) + 1;
      return;
    }

    const d = p.extraction || {};
    if (!d.is_savings_offer) {
      Object.assign(upd, { status: S.REJECTED, rank: '', reject_reason: `自動判定: 節約情報ではない（${d.not_offer_reason || '理由なし'}）`, genre: d.genre || item.genre, summary: d.summary || '', error_message: '' });
      out.push({ _type: 'item_update', row: L.toRow('items', upd, { partial: true }) });
      counts[S.REJECTED] = (counts[S.REJECTED] || 0) + 1;
      return;
    }

    // 公式情報の確認
    let official = { status: 'unverified', detail: [] };
    if (p.official_mode === 'primary') official = { status: p.critical ? 'unverified' : 'verified', detail: ['一次情報（発表元のページ）'] };
    else if (p.official_mode === 'primary_feed_only') official = { status: 'partial', detail: ['一次情報だが本文未取得（フィード要約のみ）'] };
    else if (p.official_mode === 'fetch') {
      if (p.url) {
        const res = L.httpResult(responses[i]);
        official = res.ok ? L.verifyAgainstOfficial(d, L.htmlToText(res.body, 30000)) : { status: 'unverified', detail: [`公式ページ取得失敗: ${res.error}`] };
      } else official = { status: 'unverified', detail: [`公式ページ未取得: ${p.official_robots_reason || ''}`] };
    } else official.detail = ['公式URLが本文から特定できない'];

    const targets = L.parseTargetAreas(settings.target_areas);
    let area = L.matchArea(d.area_scope, d.areas, targets);
    if (area.decision === 'unknown') {
      // AI で判断できない場合はタイトル等から推定
      const pre = L.prefilterRegion(`${item.title} ${d.audience_note || ''} ${d.summary || ''}`, targets);
      if (pre.decision === 'out') area = { decision: 'out', label: pre.prefectures.join('・') + '（推定）' };
    }
    const ev = L.evaluate(d, { settings, today, areaDecision: area.decision, publishedDate: item.published_at ? String(item.published_at).slice(0, 10) : '', officialStatus: official.status });
    const campaignKey = L.campaignKeyFor(d.provider, d.campaign_name, d.end_date);
    const postUrl = p.official_url || item.link;
    const post = ev.evaluable ? L.buildPost({ data: d, evaluation: ev, url: postUrl, settings }) : null;

    const reviewReasons = [];
    if (!ev.evaluable) reviewReasons.push('評価不能（特典額を確認できない）');
    if (p.critical) reviewReasons.push('必須項目の検証に失敗');
    if (official.status === 'unverified') reviewReasons.push('公式情報で未確認');
    if (d.confidence === 'low') reviewReasons.push('抽出の確度が低い');
    if (post && !post.within_limit) reviewReasons.push('投稿文が文字数上限を超過');
    if ((p.issues || []).length >= 3) reviewReasons.push('検証で複数の不一致');

    let status = reviewReasons.length ? S.REVIEW : S.PENDING;
    let rejectReason = '';
    if (d.end_date && d.end_date < today) status = S.EXPIRED;
    if (status !== S.EXPIRED && area.decision === 'out') { status = S.REJECTED; rejectReason = `自動: 対象地域外（${area.label}）`; }
    if (area.decision === 'unknown' && targets.enabled && status === S.PENDING) reviewReasons.push('対象地域を確認');
    const dupOf = campaignKey && activeCampaigns.get(campaignKey);
    if (status !== S.EXPIRED && dupOf && dupOf !== item.item_id) { status = S.REJECTED; rejectReason = `重複キャンペーン: ${dupOf}`; }
    if (campaignKey && !dupOf && [S.PENDING, S.REVIEW].includes(status)) activeCampaigns.set(campaignKey, item.item_id);

    Object.assign(upd, {
      status,
      rank: ev.evaluable ? ev.rank : '要確認',
      score: ev.evaluable ? ev.score : '',
      genre: d.genre || item.genre,
      campaign_name: d.campaign_name || '',
      provider: d.provider || '',
      net_savings_yen: ev.evaluable ? ev.net_savings_yen : '',
      reward_value_yen: ev.evaluable ? ev.reward_value_yen : '',
      required_spend_yen: L.isNum(d.required_spend_yen) ? d.required_spend_yen : '',
      est_minutes: ev.evaluable ? ev.est_minutes : '',
      yen_per_hour: ev.evaluable ? ev.yen_per_hour : '',
      start_date: d.start_date || '',
      end_date: d.end_date || item.end_date || '',
      audience: [d.audience_note || L.AUDIENCE_LABEL[d.audience] || '', area.label && area.decision !== 'unknown' ? `地域:${area.label}` : ''].filter(Boolean).join(' / '),
      key_conditions: (d.key_conditions || []).join(' / '),
      risks: (d.risks || []).join(' / '),
      flags: (ev.flags || []).join(' / '),
      official_url: p.official_url || '',
      official_status: `${official.status}: ${(official.detail || []).join(' / ')}`.slice(0, 300),
      score_breakdown: ev.breakdown || '',
      scenarios_json: ev.scenarios || [],
      evidence_json: (d.rewards || []).map((r) => ({ kind: r.kind, amount: r.amount_yen, rate: r.rate_percent, cap: r.cap_yen, evidence: r.evidence })),
      validation_issues: (p.issues || []).concat(post && post.hook_issue ? [`一言要約を不採用: ${post.hook_issue}`] : []).join(' / '),
      summary: d.summary || '',
      post_text: post ? post.text : '',
      post_length: post ? post.length : '',
      campaign_key: campaignKey,
      review_note: reviewReasons.join(' / '),
      reject_reason: rejectReason,
      error_message: '',
    });
    out.push({ _type: 'item_update', row: L.toRow('items', upd, { partial: true }) });
    counts[status] = (counts[status] || 0) + 1;
  });

  out.push({ _type: 'run', row: L.toRow('run_log', {
    timestamp: nowIso, workflow: 'B_analyze',
    summary: `評価${prev.length}件: ${Object.entries(counts).map(([k, v]) => `${k}${v}`).join(' ')}`,
    analyzed: prev.length, errors: counts[S.ERROR] || 0, cost_jpy: L.round(totalCost, 3),
  }) });
  return out;
}

module.exports = { run };
