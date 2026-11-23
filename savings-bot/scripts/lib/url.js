'use strict';
// URL の正規化・ドメイン判定。URL クラスは Node / n8n Code ノードの双方で利用可能。

const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|yclid|mc_cid|mc_eid|_ga|ref|ref_src|from|via|spm|cmpid|icid)$/i;

function isHttpUrl(s) {
  if (typeof s !== 'string') return false;
  try {
    const u = new URL(s.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (e) { return false; }
}

/** 重複判定用の正規化 URL（トラッキングパラメータ・フラグメント・末尾スラッシュ除去） */
function canonicalizeUrl(s) {
  if (!isHttpUrl(s)) return '';
  const u = new URL(s.trim());
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if (u.hostname.startsWith('www.')) u.hostname = u.hostname.slice(4);
  const keep = [];
  u.searchParams.forEach((v, k) => { if (!TRACKING_PARAMS.test(k)) keep.push([k, v]); });
  keep.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  u.search = '';
  for (const [k, v] of keep) u.searchParams.append(k, v);
  let out = `${u.hostname}${u.port ? ':' + u.port : ''}${u.pathname.replace(/\/+$/, '') || ''}`;
  const q = u.searchParams.toString();
  if (q) out += `?${q}`;
  return out;
}

function originOf(s) {
  if (!isHttpUrl(s)) return '';
  return new URL(s.trim()).origin;
}

function hostOf(s) {
  if (!isHttpUrl(s)) return '';
  return new URL(s.trim()).hostname.toLowerCase();
}

function pathWithQuery(s) {
  if (!isHttpUrl(s)) return '/';
  const u = new URL(s.trim());
  return (u.pathname || '/') + (u.search || '');
}

/** 簡易な登録可能ドメイン（example.co.jp / example.com を返す） */
function registrableDomain(s) {
  const host = s && s.includes('/') ? hostOf(s) : String(s || '').toLowerCase();
  if (!host) return '';
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const sld = parts[parts.length - 2];
  const tld = parts[parts.length - 1];
  const jpSecond = ['co', 'ne', 'or', 'go', 'ac', 'ed', 'lg', 'gr', 'ad'];
  if (tld === 'jp' && jpSecond.includes(sld)) return parts.slice(-3).join('.');
  if (tld === 'uk' && ['co', 'ac', 'gov', 'org'].includes(sld)) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

function sameSite(a, b) {
  const ra = registrableDomain(a), rb = registrableDomain(b);
  return !!ra && ra === rb;
}

function isGovernmentHost(s) {
  const h = s && s.includes('/') ? hostOf(s) : String(s || '');
  return /\.(go|lg)\.jp$/.test(h);
}

module.exports = { isHttpUrl, canonicalizeUrl, originOf, hostOf, pathWithQuery, registrableDomain, sameSite, isGovernmentHost };
