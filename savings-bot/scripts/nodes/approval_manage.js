'use strict';
// Workflow C / Manage Approvals：期限切れ・承認ガード・重複投稿防止・エラー再試行・日次集計
// 入力: Read Items / 参照: Read Settings, Read Cost Log
// 出力: _type = item_update | run | error

function run(ctx, L) {
  const { settings } = L.loadSettings(L.fromRows(ctx.node('Read Settings')));
  const costRows = L.fromRows(ctx.node('Read Cost Log'));
  const nowIso = L.toJstIso(ctx.now);
  const today = L.jstDate(ctx.now);
  const month = L.jstMonth(ctx.now);
  const rows = L.fromRows(ctx.input);
  const { updates, stats, warnings } = L.manageItems(rows, { today, nowIso, settings });
  const out = updates.map((u) => ({ _type: 'item_update', row: L.toRow('items', u, { partial: true }) }));
  const spent = L.monthSpentJpy(costRows, month);
  const budgetNote = spent >= settings.monthly_budget_jpy ? ' / 月次予算上限に到達（AI評価停止中）' : '';
  for (const w of warnings) out.push({ _type: 'error', row: L.toRow('errors', { timestamp: nowIso, workflow: 'C_approval', stage: 'status', source_id: '', item_id: '', message: w, detail: '' }) });
  out.push({ _type: 'run', row: L.toRow('run_log', {
    timestamp: nowIso, workflow: 'C_approval',
    summary: `更新${updates.length}件 / ${Object.entries(stats).map(([k, v]) => `${k}${v}`).join(' ')} / 今月のAI費用 約${spent}円（予算${settings.monthly_budget_jpy}円）${budgetNote}`,
    errors: warnings.length, cost_jpy: spent,
  }) });
  return out;
}

module.exports = { run };
