'use strict';
// 承認管理（Workflow C）のテスト
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../scripts/lib');

const S = L.DEFAULT_SETTINGS;
const ctx = { today: '2026-11-23', nowIso: '2026-11-23T07:10:00+09:00', settings: S };
const POST = '【お得度A】テスト\n実質節約：約1,000円\nhttps://example.com/c';
const row = (over) => Object.assign({ item_id: 'i1', status: '承認待ち', post_text: POST, post_length: L.weightedLength(POST), end_date: '2026-12-31', campaign_key: '', approved_by: '', approved_text_hash: '' }, over);
const find = (res, id) => res.updates.find((u) => u.item_id === id);

test('期限切れ: 終了日を過ぎた未投稿の行は期限切れ', () => {
  const res = L.manageItems([
    row({ item_id: 'a', end_date: '2026-11-22' }),
    row({ item_id: 'b', end_date: '2026-11-23' }),
    row({ item_id: 'c', end_date: '2026-11-01', status: '投稿済み', posted_at: '2026-10-30' }),
    row({ item_id: 'd', end_date: '2026/11/20', status: '承認済み', approved_by: 'YM' }),
    row({ item_id: 'e', end_date: '' }),
  ], ctx);
  assert.equal(find(res, 'a').status, '期限切れ');
  assert.equal(find(res, 'b'), undefined, '当日はまだ有効');
  assert.equal(find(res, 'c'), undefined, '投稿済みは変更しない');
  assert.equal(find(res, 'd').status, '期限切れ', 'スラッシュ形式の日付も判定');
  assert.equal(find(res, 'e'), undefined);
});

test('承認ガード: 承認者なしの承認済みは承認待ちに戻す', () => {
  const res = L.manageItems([row({ status: '承認済み' })], ctx);
  assert.equal(find(res, 'i1').status, '承認待ち');
  assert.match(find(res, 'i1').review_note, /承認者/);
});

test('承認ガード: 初回は本文ハッシュを記録、承認後の本文変更で再承認', () => {
  const r = row({ status: '承認済み', approved_by: 'YM' });
  const first = L.manageItems([r], ctx);
  const u = find(first, 'i1');
  assert.equal(u.approved_text_hash, L.textHash(POST));
  assert.equal(L.canAutoPost(r, ctx.today).ok, true);
  // 人間が承認後に本文を編集
  r.post_text = POST + ' 追記';
  assert.equal(L.canAutoPost(r, ctx.today).ok, false);
  const second = L.manageItems([r], ctx);
  assert.equal(find(second, 'i1').status, '承認待ち');
  assert.match(find(second, 'i1').review_note, /再承認/);
});

test('承認ガード: 文字数超過・URLなしは差し戻し', () => {
  const res = L.manageItems([
    row({ item_id: 'long', status: '承認済み', approved_by: 'YM', post_text: 'あ'.repeat(150) + ' https://e.com' }),
    row({ item_id: 'nourl', status: '承認済み', approved_by: 'YM', post_text: '本文のみ' }),
  ], ctx);
  assert.equal(find(res, 'long').status, '承認待ち');
  assert.equal(find(res, 'nourl').status, '承認待ち');
});

test('重複投稿防止: 同一キャンペーンが期間内に投稿済みなら却下', () => {
  const res = L.manageItems([
    row({ item_id: 'posted', status: '投稿済み', campaign_key: 'k1', posted_at: '2026-11-10T10:00:00+09:00' }),
    row({ item_id: 'dup', status: '承認待ち', campaign_key: 'k1' }),
    row({ item_id: 'other', status: '承認待ち', campaign_key: 'k2' }),
    row({ item_id: 'oldpost', status: '投稿済み', campaign_key: 'k3', posted_at: '2026-08-01' }),
    row({ item_id: 'again', status: '承認待ち', campaign_key: 'k3' }),
  ], ctx);
  assert.equal(find(res, 'dup').status, '却下');
  assert.match(find(res, 'dup').reject_reason, /posted/);
  assert.equal(find(res, 'other'), undefined);
  assert.equal(find(res, 'again'), undefined, '期間外の再投稿は許容');
});

test('重複投稿防止: 同一キャンペーンの承認済みは1件だけ残す', () => {
  const res = L.manageItems([
    row({ item_id: 'x1', status: '承認済み', approved_by: 'A', campaign_key: 'k' }),
    row({ item_id: 'x2', status: '承認済み', approved_by: 'A', campaign_key: 'k' }),
  ], ctx);
  assert.equal(find(res, 'x2').status, '承認待ち');
  assert.notEqual(find(res, 'x1').status, '承認待ち');
});

test('エラー再試行: 上限未満は未評価に戻し、上限到達はエラーのまま', () => {
  const res = L.manageItems([
    row({ item_id: 'e1', status: 'エラー', retry_count: '1' }),
    row({ item_id: 'e3', status: 'エラー', retry_count: 3 }),
  ], ctx);
  assert.equal(find(res, 'e1').status, '未評価');
  assert.equal(find(res, 'e3'), undefined);
});

test('自動処理は承認済み・投稿済みを設定しない', () => {
  assert.ok(!L.AUTOMATION_ALLOWED.includes('承認済み'));
  assert.ok(!L.AUTOMATION_ALLOWED.includes('投稿済み'));
  const rows = [row({ status: '承認待ち' }), row({ item_id: 'n', status: '未評価' }), row({ item_id: 'r', status: '要確認', end_date: '2026-01-01' })];
  const res = L.manageItems(rows, ctx);
  for (const u of res.updates) if (u.status) assert.ok(L.AUTOMATION_ALLOWED.includes(u.status), u.status);
});

test('不明なステータスは警告', () => {
  const res = L.manageItems([row({ status: 'しょうにん' })], ctx);
  assert.equal(res.warnings.length, 1);
});

test('文字数: 人間が編集した投稿文の post_length を更新', () => {
  const res = L.manageItems([row({ post_length: 10 }), row({ item_id: 'same', post_length: L.weightedLength(POST) })], ctx);
  assert.equal(find(res, 'i1').post_length, L.weightedLength(POST));
  assert.equal(find(res, 'same'), undefined);
});

test('滞留: 未評価のまま backlog_days を過ぎた行は自動で却下', () => {
  const res = L.manageItems([
    row({ item_id: 'old', status: '未評価', fetched_at: '2026-11-10T10:00:00+09:00' }),
    row({ item_id: 'new', status: '未評価', fetched_at: '2026-11-20T10:00:00+09:00' }),
  ], ctx);
  assert.equal(find(res, 'old').status, '却下');
  assert.match(find(res, 'old').reject_reason, /未評価のまま/);
  assert.equal(find(res, 'new'), undefined);
});

test('地域: 地域判定の導入前に評価された東京向けの行は自動で却下', () => {
  const res = L.manageItems([
    row({ item_id: 'tokyo', status: '承認待ち', title: '東京都の子育て世帯にポイント付与', audience: '都内在住の人' }),
    row({ item_id: 'hiro', status: '承認待ち', title: '広島県のプレミアム商品券', audience: '' }),
    row({ item_id: 'nat', status: '承認待ち', title: 'ドコモ、dポイント還元', audience: 'dカード会員' }),
    row({ item_id: 'done', status: '承認待ち', title: '東京都の企業のキャンペーン', audience: 'dカード会員 / 地域:全国' }),
  ], ctx);
  assert.equal(find(res, 'tokyo').status, '却下');
  assert.match(find(res, 'tokyo').reject_reason, /対象地域外/);
  assert.equal(find(res, 'hiro'), undefined);
  assert.equal(find(res, 'nat'), undefined);
  assert.equal(find(res, 'done'), undefined, 'AI で地域判定済みの行は推定で上書きしない');
});
