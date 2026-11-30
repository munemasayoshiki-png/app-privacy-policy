'use strict';
// Workflow A / Parse & Dedup：取得結果の解析・正規化・フィルタ・重複排除
// 入力: Fetch Source の出力（Plan Fetch と 1:1、同じ順序）
// 参照: Plan Fetch, Read Items, Read Settings
// 出力: _type = item | error | source | run の行（後段の Pick ノードで振り分け）

function run(ctx, L) {
  const plans = ctx.node('Plan Fetch');
  const responses = ctx.input;
  if (plans.length !== responses.length) throw new Error(`Plan Fetch(${plans.length})とFetch Source(${responses.length})の件数が一致しない`);
  const { settings, warnings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const targets = L.parseTargetAreas(settings.target_areas);
  const existing = L.fromRows(ctx.node('Read Items')).filter((r) => r.item_id);
  const nowIso = L.toJstIso(ctx.now);
  const today = L.jstDate(ctx.now);
  const out = [];
  const errors = [];
  const stats = { fetched: 0, new_items: 0, duplicates: 0, filtered: 0, errors: 0 };
  const candidates = [];
  const perSourceNew = {};

  warnings.forEach((w) => errors.push({ timestamp: nowIso, workflow: 'A_collect', stage: 'settings', source_id: '', item_id: '', message: w, detail: '' }));

  plans.forEach((src, i) => {
    const res = L.httpResult(responses[i]);
    const srcUpdate = { source_id: src.source_id, last_fetched_at: nowIso };
    let parsed = null;
    if (src.plan_error) {
      res.ok = false; res.error = src.plan_error;
    }
    if (res.ok) {
      parsed = String(src.type).toLowerCase() === 'jgrants' ? L.parseJgrants(res.body) : L.parseFeed(res.body);
      if (parsed.error && parsed.items.length === 0) { res.ok = false; res.error = parsed.error; }
    }
    if (!res.ok) {
      const fails = L.toNum(src.consecutive_failures, 0) + 1;
      Object.assign(srcUpdate, { last_status: 'エラー', last_error: res.error, consecutive_failures: fails, last_item_count: 0, last_new_count: 0 });
      errors.push({ timestamp: nowIso, workflow: 'A_collect', stage: 'fetch', source_id: src.source_id, item_id: '', message: res.error, detail: `${src.url || src.plan_error}${fails >= 3 ? ` / ${fails}回連続失敗` : ''}` });
      out.push({ _type: 'source', row: L.toRow('sources', srcUpdate, { partial: true }) });
      return;
    }
    const maxAge = L.toNum(src.max_age_days, settings.max_age_days);
    const maxItems = L.toNum(src.max_items, 30);
    let count = 0;
    for (const it of parsed.items) {
      stats.fetched++;
      const text = `${it.title} ${it.description}`;
      const kw = L.keywordFilter(text, src.include_keywords, src.exclude_keywords);
      if (!kw.pass) { stats.filtered++; continue; }
      const pub = it.published_at ? it.published_at.slice(0, 10) : '';
      const age = pub ? L.daysBetweenYmd(pub, today) : null;
      if (age !== null && age > maxAge) { stats.filtered++; continue; }
      if (it.end_date && it.end_date < today) { stats.filtered++; continue; } // 終了済み
      if (!it.link) { stats.filtered++; continue; }
      // 対象地域の推定（タイトルと jGrants の対象地域だけで判定。本文の会社所在地で誤判定しないため）
      if (L.prefilterRegion(`${it.title} ${it.area_text || ''}`, targets).decision === 'out') { stats.filtered++; stats.out_of_area = (stats.out_of_area || 0) + 1; continue; }
      if (count >= maxItems) { stats.filtered++; continue; }
      count++;
      candidates.push({
        title: it.title, link: it.link, guid: it.guid, description: it.description,
        fetch_url: it.fetch_url || it.link, published_at: it.published_at, end_date: it.end_date || '',
        source_id: src.source_id, source_name: src.name, source_trust: src.trust || 'media',
        genre: L.guessGenre(`${text} ${(it.categories || []).join(' ')}`, src.genre_default),
      });
    }
    srcUpdate._candidates = count;
    Object.assign(srcUpdate, { last_status: 'OK', last_error: '', consecutive_failures: 0, last_item_count: parsed.items.length });
    out.push({ _type: 'source', row: srcUpdate });
  });

  // 重複排除（既存行 + 今回の取得分の中）
  const { kept, duplicates } = L.dedupItems(candidates, existing, { similarityThreshold: 0.8 });
  stats.duplicates = duplicates.length;
  for (const c of kept) {
    perSourceNew[c.source_id] = (perSourceNew[c.source_id] || 0) + 1;
    const row = Object.assign({}, c, {
      item_id: `itm_${c.dedup_key.slice(0, 16)}`,
      status: L.STATUS.NEW,
      fetched_at: nowIso,
      retry_count: 0,
      updated_at: nowIso,
    });
    out.push({ _type: 'item', row: L.toRow('items', row) });
  }
  stats.new_items = kept.length;
  for (const o of out) {
    if (o._type !== 'source') continue;
    if (o.row.last_status === 'OK') o.row.last_new_count = perSourceNew[o.row.source_id] || 0;
    delete o.row._candidates;
    o.row = L.toRow('sources', o.row, { partial: true });
  }
  stats.errors = errors.length;
  for (const e of errors) out.push({ _type: 'error', row: L.toRow('errors', e) });
  out.push({ _type: 'run', row: L.toRow('run_log', {
    timestamp: nowIso, workflow: 'A_collect',
    summary: `情報源${plans.length}件を取得、新規${stats.new_items}件${stats.out_of_area ? `（対象地域外で除外${stats.out_of_area}件）` : ''}`,
    fetched: stats.fetched, new_items: stats.new_items, duplicates: stats.duplicates, filtered: stats.filtered, errors: stats.errors,
    analyzed: '', cost_jpy: '',
  }) });
  return out;
}

module.exports = { run };
