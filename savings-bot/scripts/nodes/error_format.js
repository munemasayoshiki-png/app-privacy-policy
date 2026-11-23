'use strict';
// Workflow E / Format Error：Error Trigger の内容を errors シートの行にする（Config ノードの後なので Error Trigger を直接参照）
// 個人情報・秘密情報を含まないよう、メッセージとノード名・実行 ID のみ記録する

function run(ctx, L) {
  const nowIso = L.toJstIso(ctx.now);
  return ctx.node('Error Trigger').map((e) => {
    const exec = e.execution || {};
    const wf = e.workflow || {};
    const err = exec.error || e.error || {};
    const message = String(err.message || '不明なエラー').slice(0, 500);
    return { _type: 'error', row: L.toRow('errors', {
      timestamp: nowIso,
      workflow: wf.name || '',
      stage: exec.lastNodeExecuted || (err.node && err.node.name) || 'workflow',
      source_id: '',
      item_id: '',
      message: `ワークフロー停止: ${message}`,
      detail: `execution_id=${exec.id || ''} mode=${exec.mode || ''}`,
    }) };
  });
}

module.exports = { run };
