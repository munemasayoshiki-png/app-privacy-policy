'use strict';
// 承認管理（Workflow C）：期限切れ判定、承認ガード、重複投稿防止、エラー再試行

const { hashKey, daysBetweenYmd, toNum, parseDate, jstDate } = require('./util');
const { weightedLength, extractUrls } = require('./xtext');
const { parseTargetAreas, prefilterRegion } = require('./region');

const STATUS = {
  NEW: '未評価', REVIEW: '要確認', PENDING: '承認待ち', APPROVED: '承認済み',
  REJECTED: '却下', POSTED: '投稿済み', EXPIRED: '期限切れ', ERROR: 'エラー',
};
const ALL_STATUSES = Object.values(STATUS);
// AI・自動処理が設定してよいステータス（承認済み・投稿済みは人間のみ）
const AUTOMATION_ALLOWED = [STATUS.NEW, STATUS.REVIEW, STATUS.PENDING, STATUS.REJECTED, STATUS.EXPIRED, STATUS.ERROR];

function textHash(text) { return hashKey(`post:${String(text || '').normalize('NFC').trim()}`); }

function rowDate(v) {
  if (!v) return '';
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = parseDate(s);
  return d ? jstDate(d) : '';
}

function appendNote(prev, note) {
  const p = String(prev || '').trim();
  if (p.includes(note)) return p;
  return p ? `${p} / ${note}` : note;
}

/**
 * 将来 X API で自動投稿する場合に必ず通すガード。
 * 人間が承認し、承認後に本文が変わっていない場合だけ true。
 */
function canAutoPost(row, today, limit) {
  const reasons = [];
  if (row.status !== STATUS.APPROVED) reasons.push('ステータスが承認済みではない');
  if (!String(row.approved_by || '').trim()) reasons.push('承認者が未入力');
  if (!row.approved_text_hash || row.approved_text_hash !== textHash(row.post_text)) reasons.push('承認時から本文が変更されている');
  if (!String(row.post_text || '').trim()) reasons.push('本文が空');
  else if (weightedLength(row.post_text) > (limit || 280)) reasons.push('文字数超過');
  if (row.posted_at) reasons.push('投稿済み');
  const end = rowDate(row.end_date);
  if (end && today && end < today) reasons.push('期限切れ');
  return { ok: reasons.length === 0, reasons };
}

/**
 * items シートの全行から更新内容を計算する。
 * @returns {{ updates: object[], stats: object }}
 */
function manageItems(rows, ctx) {
  const today = ctx.today;
  const nowIso = ctx.nowIso;
  const s = ctx.settings;
  const limit = s.post_max_weighted || 280;
  const updates = new Map();
  const upd = (row, fields) => {
    const cur = updates.get(row.item_id) || { item_id: row.item_id };
    Object.assign(cur, fields, { updated_at: nowIso });
    updates.set(row.item_id, cur);
    Object.assign(row, fields);
  };
  const valid = rows.filter((r) => r && r.item_id);
  const unknownStatus = valid.filter((r) => r.status && !ALL_STATUSES.includes(r.status));

  // 1) 期限切れ
  for (const r of valid) {
    if ([STATUS.POSTED, STATUS.REJECTED, STATUS.EXPIRED].includes(r.status)) continue;
    const end = rowDate(r.end_date);
    if (end && end < today) upd(r, { status: STATUS.EXPIRED, review_note: appendNote(r.review_note, `終了日${end}を経過`) });
  }

  // 1b) 未評価のまま backlog_days を過ぎた行（優先度が低く評価されなかったもの）
  for (const r of valid) {
    if (r.status !== STATUS.NEW) continue;
    const fetched = rowDate(r.fetched_at);
    const age = fetched ? daysBetweenYmd(fetched, today) : null;
    if (age !== null && age > (s.backlog_days || 7)) upd(r, { status: STATUS.REJECTED, reject_reason: `自動: 未評価のまま${age}日経過（優先度が低くAI評価を見送り）` });
  }

  // 1c) 対象地域外（地域の判定を導入する前に評価された行も、タイトル・対象者の記述から推定して除外）
  const targets = parseTargetAreas(s.target_areas);
  if (targets.enabled) {
    for (const r of valid) {
      if (![STATUS.NEW, STATUS.PENDING, STATUS.REVIEW].includes(r.status)) continue;
      if (/地域:/.test(String(r.audience || ''))) continue; // AI で地域判定済み
      const pre = prefilterRegion(`${r.title || ''} ${r.audience || ''} ${r.summary || ''} ${r.key_conditions || ''}`, targets);
      if (pre.decision === 'out') upd(r, { status: STATUS.REJECTED, reject_reason: `自動: 対象地域外（${pre.prefectures.join('・')}・推定）` });
    }
  }

  // 2) エラーの再試行
  for (const r of valid) {
    if (r.status !== STATUS.ERROR) continue;
    const retries = toNum(r.retry_count, 0);
    if (retries < s.max_retries) upd(r, { status: STATUS.NEW });
  }

  // 3) 承認ガード
  for (const r of valid) {
    if (r.status !== STATUS.APPROVED) continue;
    const problems = [];
    if (!String(r.approved_by || '').trim()) problems.push('承認者(approved_by)が未入力');
    if (!String(r.post_text || '').trim()) problems.push('投稿文が空');
    else {
      if (weightedLength(r.post_text) > limit) problems.push(`投稿文が${limit}を超過(${weightedLength(r.post_text)})`);
      if (extractUrls(r.post_text).length === 0) problems.push('投稿文に根拠URLがない');
    }
    const h = textHash(r.post_text);
    if (problems.length) {
      upd(r, { status: STATUS.PENDING, approved_text_hash: '', review_note: appendNote(r.review_note, `承認差し戻し: ${problems.join('、')}`) });
    } else if (!r.approved_text_hash) {
      upd(r, { approved_text_hash: h, approved_at: r.approved_at || nowIso, post_length: weightedLength(r.post_text) });
    } else if (r.approved_text_hash !== h) {
      upd(r, { status: STATUS.PENDING, approved_text_hash: '', approved_at: '', review_note: appendNote(r.review_note, '承認後に本文が変更されたため再承認が必要') });
    }
  }

  // 4) 重複投稿防止（同一キャンペーンが期間内に投稿済み）
  const posted = valid.filter((r) => r.status === STATUS.POSTED && r.campaign_key);
  for (const r of valid) {
    if (![STATUS.PENDING, STATUS.APPROVED, STATUS.REVIEW].includes(r.status) || !r.campaign_key) continue;
    const dup = posted.find((p) => p.item_id !== r.item_id && p.campaign_key === r.campaign_key && (() => {
      const pd = rowDate(p.posted_at);
      const diff = pd ? daysBetweenYmd(pd, today) : 0;
      return diff === null || diff <= s.dup_post_window_days;
    })());
    if (dup) upd(r, { status: STATUS.REJECTED, reject_reason: `重複投稿防止: ${dup.item_id} で投稿済み` });
  }
  // 承認済み同士の重複：最初の 1 件以外は承認待ちへ
  const seen = new Map();
  for (const r of valid) {
    if (r.status !== STATUS.APPROVED || !r.campaign_key) continue;
    if (seen.has(r.campaign_key)) upd(r, { status: STATUS.PENDING, approved_text_hash: '', review_note: appendNote(r.review_note, `同一キャンペーンが承認済み: ${seen.get(r.campaign_key)}`) });
    else seen.set(r.campaign_key, r.item_id);
  }

  // 5) 人間が編集した投稿文の文字数を更新
  for (const r of valid) {
    if (![STATUS.PENDING, STATUS.REVIEW, STATUS.APPROVED].includes(r.status) || !r.post_text) continue;
    const len = weightedLength(r.post_text);
    if (Number(r.post_length) !== len) upd(r, { post_length: len });
  }

  // 6) 投稿済みの記録補完
  for (const r of valid) {
    if (r.status === STATUS.POSTED && !r.posted_at) upd(r, { posted_at: nowIso });
  }

  const stats = {};
  for (const st of ALL_STATUSES) stats[st] = 0;
  for (const r of valid) if (stats[r.status] !== undefined) stats[r.status]++;
  return {
    updates: Array.from(updates.values()),
    stats,
    warnings: unknownStatus.map((r) => `不明なステータス: ${r.item_id} = ${r.status}`),
  };
}

module.exports = { STATUS, ALL_STATUSES, AUTOMATION_ALLOWED, textHash, canAutoPost, manageItems, rowDate };
