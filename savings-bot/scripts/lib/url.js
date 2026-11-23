'use strict';
// URL の解析・正規化・ドメイン判定。
// 注意: n8n の Code ノード（タスクランナー）のサンドボックスには URL / URLSearchParams が存在しないため、
// グローバルの URL クラスを使わずに自前で解析する。

const TRACKING_PARAMS = /^(utm_[a-z]+|fbclid|gclid|yclid|mc_cid|mc_eid|_ga|ref|ref_src|from|via|spm|cmpid|icid)$/i;
const URL_RE = /^(https?):\/\/(?:[^@/?#\s]*@)?([^:/?#\s]+)(?::(\d{1,5}))?([^?#\s]*)(\?[^#\s]*)?(#\S*)?$/i;

/** http(s) URL を分解する。不正なら null */
function parseUrl(s) {
  if (typeof s !== 'string') return null;
  const m = s.trim().match(URL_RE);
  if (!m) return null;
  const host = m[2].toLowerCase();
  if (!/^[^\s"'<>\\^`{|}]+$/.test(host) || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return null;
  const protocol = m[1].toLowerCase();
  const port = m[3] && !((protocol === 'http' && m[3] === '80') || (protocol === 'https' && m[3] === '443')) ? m[3] : '';
  return { protocol, host, port, pathname: m[4] || '/', search: m[5] && m[5] !== '?' ? m[5] : '', hash: m[6] || '' };
}

function isHttpUrl(s) { return parseUrl(s) !== null; }

function originOf(s) {
  const u = parseUrl(s);
  return u ? `${u.protocol}://${u.host}${u.port ? ':' + u.port : ''}` : '';
}

function hostOf(s) {
  const u = parseUrl(s);
  return u ? u.host : '';
}

function pathWithQuery(s) {
  const u = parseUrl(s);
  return u ? (u.pathname || '/') + u.search : '/';
}

function normalizePath(path) {
  const out = [];
  const parts = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p === '..') { if (out.length > 1) out.pop(); }
    else if (p !== '.') out.push(p);
  }
  const last = parts[parts.length - 1];
  if (last === '.' || last === '..') out.push('');
  const joined = out.join('/');
  return joined.startsWith('/') ? joined : '/' + joined;
}

/** 相対 URL を base 基準で絶対 URL にする。http(s) 以外（mailto: 等）は '' */
function resolveUrl(href, base) {
  const h = String(href || '').trim();
  if (!h) return '';
  if (isHttpUrl(h)) return h;
  if (/^[a-z][a-z0-9+.-]*:/i.test(h)) return ''; // 別スキーム
  const b = parseUrl(base);
  if (!b) return '';
  const origin = `${b.protocol}://${b.host}${b.port ? ':' + b.port : ''}`;
  let out;
  if (h.startsWith('//')) out = `${b.protocol}:${h}`;
  else if (h.startsWith('/')) out = origin + h;
  else if (h.startsWith('?')) out = origin + b.pathname + h;
  else if (h.startsWith('#')) out = origin + b.pathname + b.search + h;
  else {
    const dir = b.pathname.replace(/[^/]*$/, '');
    const m = h.match(/^([^?#]*)(.*)$/);
    out = origin + normalizePath(dir + m[1]) + m[2];
  }
  return isHttpUrl(out) ? out : '';
}

/** 重複判定用の正規化 URL（トラッキングパラメータ・フラグメント・末尾スラッシュ除去） */
function canonicalizeUrl(s) {
  const u = parseUrl(s);
  if (!u) return '';
  const host = u.host.startsWith('www.') ? u.host.slice(4) : u.host;
  const params = u.search.replace(/^\?/, '').split('&').filter(Boolean)
    .filter((kv) => !TRACKING_PARAMS.test(kv.split('=')[0]))
    .sort();
  let out = `${host}${u.port ? ':' + u.port : ''}${u.pathname.replace(/\/+$/, '')}`;
  if (params.length) out += `?${params.join('&')}`;
  return out;
}

/** 簡易な登録可能ドメイン（example.co.jp / example.com を返す） */
function registrableDomain(s) {
  const host = s && s.includes('/') ? hostOf(s) : String(s || '').toLowerCase();
  if (!host) return '';
  if (/^\d+(\.\d+){3}$/.test(host)) return host; // IP アドレス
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

module.exports = { parseUrl, isHttpUrl, resolveUrl, canonicalizeUrl, originOf, hostOf, pathWithQuery, registrableDomain, sameSite, isGovernmentHost };
