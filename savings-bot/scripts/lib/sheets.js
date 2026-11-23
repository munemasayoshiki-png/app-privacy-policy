'use strict';
// Google スプレッドシートの列定義（唯一の定義元。テンプレート生成・ワークフローの両方で使用）

const SHEETS = {
  items: [
    'item_id', 'status', 'rank', 'score', 'genre', 'title', 'campaign_name', 'provider',
    'net_savings_yen', 'est_minutes', 'yen_per_hour', 'end_date', 'start_date',
    'post_text', 'post_length', 'review_note', 'reject_reason', 'approved_by', 'approved_at',
    'approved_text_hash', 'posted_at', 'posted_url',
    'audience', 'key_conditions', 'risks', 'flags', 'official_url', 'official_status',
    'link', 'source_id', 'source_name', 'source_trust', 'published_at', 'fetched_at', 'analyzed_at',
    'reward_value_yen', 'required_spend_yen', 'score_breakdown', 'scenarios_json', 'evidence_json',
    'validation_issues', 'summary', 'description', 'fetch_url', 'dedup_key', 'title_key', 'campaign_key',
    'retry_count', 'error_message', 'model', 'updated_at',
  ],
  sources: [
    'source_id', 'enabled', 'name', 'type', 'url', 'trust', 'genre_default', 'include_keywords',
    'exclude_keywords', 'max_items', 'max_age_days', 'fetch_interval_hours', 'tos_note',
    'last_fetched_at', 'last_status', 'last_item_count', 'last_new_count', 'consecutive_failures', 'last_error',
  ],
  settings: ['key', 'value', 'description'],
  errors: ['timestamp', 'workflow', 'stage', 'source_id', 'item_id', 'message', 'detail'],
  run_log: ['timestamp', 'workflow', 'summary', 'fetched', 'new_items', 'duplicates', 'filtered', 'errors', 'analyzed', 'cost_jpy'],
  cost_log: ['timestamp', 'month', 'workflow', 'item_id', 'model', 'prompt_tokens', 'completion_tokens', 'cost_usd', 'cost_jpy'],
};

/** シートに書く値へ変換（列外のキーを捨て、配列・オブジェクトは JSON 文字列に） */
function toRow(sheet, obj, opts) {
  const cols = SHEETS[sheet];
  if (!cols) throw new Error(`未知のシート: ${sheet}`);
  const partial = opts && opts.partial;
  const out = {};
  for (const c of cols) {
    if (partial && !(c in obj)) continue;
    let v = obj[c];
    if (v === undefined || v === null) v = '';
    else if (Array.isArray(v) || typeof v === 'object') v = JSON.stringify(v);
    else if (typeof v === 'string' && v.length > 45000) v = v.slice(0, 45000); // セル上限 50,000 文字
    out[c] = v;
  }
  return out;
}

/** シートから読んだ行（n8n の row_number 等を含む）を正規化 */
function fromRows(rows) {
  return (rows || []).filter((r) => r && typeof r === 'object' && Object.keys(r).length > 0)
    .map((r) => {
      const o = {};
      for (const [k, v] of Object.entries(r)) o[k] = typeof v === 'string' ? v.trim() : v;
      return o;
    });
}

module.exports = { SHEETS, toRow, fromRows };
