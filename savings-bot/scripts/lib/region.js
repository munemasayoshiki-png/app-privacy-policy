'use strict';
// 対象地域の判定（例: 全国 + 広島県 + 山口県東部の市町だけを扱う）
// settings.target_areas: 「|」区切り。「全国」/ 都道府県名（県全体）/ 都道府県名+市区町村名（その市町だけ）
// 空欄なら地域で絞り込まない。

const { splitList } = require('./util');

const PREFECTURES = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
  '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
  '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
];
const SHORT = Object.fromEntries(PREFECTURES.map((p) => [p === '北海道' ? '北海道' : p.replace(/[都府県]$/, ''), p]));
// 都道府県名を含まない言い方
const ALIASES = { 中国地方: '広島県', 中四国: '広島県', 山陽: '広島県', 都内: '東京都', 都民: '東京都', 道内: '北海道', 道民: '北海道', 府内: '', 県内: '', 首都圏: '東京都', 関西: '大阪府', 近畿: '大阪府', 九州: '福岡県', 東北: '宮城県', 北陸: '石川県', 四国: '香川県', 沖縄: '沖縄県', 東海: '愛知県' };

function normalizePref(s) {
  const t = String(s || '').trim();
  if (PREFECTURES.includes(t)) return t;
  if (SHORT[t]) return SHORT[t];
  return '';
}

/** 「全国|広島県|山口県岩国市」→ { any: 全国OK, whole: Set(県全体), partial: Map(県 → Set(市町)) } */
function parseTargetAreas(setting) {
  const list = splitList(setting);
  const t = { enabled: list.length > 0, nationwide: false, whole: new Set(), partial: new Map() };
  for (const raw of list) {
    const s = raw.replace(/\s+/g, '');
    if (s === '全国') { t.nationwide = true; continue; }
    const pref = PREFECTURES.find((p) => s.startsWith(p)) || (SHORT[s] ? SHORT[s] : '');
    if (!pref) continue;
    const rest = s.startsWith(pref) ? s.slice(pref.length) : '';
    if (!rest) t.whole.add(pref);
    else {
      if (!t.partial.has(pref)) t.partial.set(pref, new Set());
      t.partial.get(pref).add(rest.replace(/^.+郡/, '')); // 「玖珂郡和木町」→「和木町」
    }
  }
  return t;
}

/**
 * 文章中に出てくる都道府県（地域限定かどうかの推定用）
 * 正式名（東京都・愛知県 など）はどこでも、略称（愛知・東京 など）は【】内か行頭の「◯◯・」形式のときだけ数える
 * （「東京都」の中の「京都」を誤検出しないよう、正式名を先に取り除く）
 */
function detectPrefectures(text) {
  let s = String(text || '').normalize('NFKC');
  const found = new Set();
  for (const p of PREFECTURES.slice().sort((a, b) => b.length - a.length)) {
    if (s.includes(p)) { found.add(p); s = s.split(p).join('　'); }
  }
  const brackets = (s.match(/【[^】]{1,30}】|［[^］]{1,30}］|\[[^\]]{1,30}\]/g) || []).join(' ');
  const lead = (s.match(/^[^\s、。]{2,4}・/) || [''])[0];
  for (const [short, pref] of Object.entries(SHORT)) {
    const re = new RegExp(`(^|[【［\\[・\\s/])${short}([・】］\\]\\s/県]|$)`);
    if (re.test(brackets) || re.test(lead)) found.add(pref);
  }
  for (const [alias, pref] of Object.entries(ALIASES)) if (pref && s.includes(alias)) found.add(pref);
  return Array.from(found);
}

function mentionsNationwide(text) {
  return /全国|全都道府県|オンライン|ネット限定|EC限定|アプリ限定|どこでも/.test(String(text || '').normalize('NFKC'));
}

/**
 * AI 抽出前の安価な判定（タイトル等から推定）
 * @returns {{ decision: 'in'|'out'|'unknown', prefectures: string[] }}
 */
function prefilterRegion(text, targets) {
  if (!targets.enabled) return { decision: 'in', prefectures: [] };
  const prefs = detectPrefectures(text);
  if (prefs.length === 0 || mentionsNationwide(text)) return { decision: prefs.length ? 'in' : 'unknown', prefectures: prefs };
  const hit = prefs.some((p) => targets.whole.has(p) || targets.partial.has(p));
  return { decision: hit ? 'in' : 'out', prefectures: prefs };
}

/**
 * AI が抽出した対象地域と、設定の対象地域を照合する
 * @param {string} scope nationwide | regional | online | unknown
 * @param {{prefecture:string, municipality:string|null}[]} areas
 * @returns {{ decision: 'in'|'out'|'unknown', label: string }}
 */
function matchArea(scope, areas, targets) {
  const list = (areas || []).map((a) => ({ pref: normalizePref(a.prefecture), muni: String(a.municipality || '').trim().replace(/^.+郡/, '') })).filter((a) => a.pref);
  const label = list.map((a) => a.pref + (a.muni || '')).join('・');
  if (!targets.enabled) return { decision: 'in', label };
  if (scope === 'nationwide' || scope === 'online') return { decision: targets.nationwide ? 'in' : 'out', label: scope === 'online' ? 'オンライン' : '全国' };
  if (scope !== 'regional' || list.length === 0) return { decision: 'unknown', label: label || '不明' };
  const ok = list.some((a) => {
    if (targets.whole.has(a.pref)) return true;
    const munis = targets.partial.get(a.pref);
    if (!munis) return false;
    return !a.muni || munis.has(a.muni); // 県全体が対象のキャンペーン、または対象の市町
  });
  return { decision: ok ? 'in' : 'out', label };
}

module.exports = { PREFECTURES, normalizePref, parseTargetAreas, detectPrefectures, mentionsNationwide, prefilterRegion, matchArea };
