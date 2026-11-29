'use strict';

const { APP_ORIGIN } = require('./constants');

const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'proxy-connection',
  'content-length',
]);

/** JSON bodies larger than this are forwarded unchanged (OAuth bodies are tiny). */
const REWRITE_BODY_LIMIT = 64 * 1024;

function stripPrefix(pathname, prefix) {
  if (pathname === prefix) return '/';
  if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length) || '/';
  return null;
}

function matchProxy(pathname) {
  const { PROXY_PREFIXES } = require('./constants');
  for (const prefix of PROXY_PREFIXES) {
    const rest = stripPrefix(pathname, prefix);
    if (rest) return { prefix, upstreamPath: rest };
  }
  return null;
}

function buildUpstreamUrl(apiBase, pathname, search, prefix) {
  const base = String(apiBase || '').replace(/\/+$/, '');
  const rest = stripPrefix(pathname, prefix) || '/';
  return `${base}${rest}${search || ''}`;
}

/**
 * Drop Domain so the cookie is stored for the app:// origin that received it.
 * A Domain=localhost (or the API host) would not match app://app.lascoapp.com.
 */
function rewriteSetCookie(cookie) {
  const parts = String(cookie || '').split(';').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return '';
  const kept = parts.filter((part, index) => {
    if (index === 0) return true;
    const name = part.split('=')[0].trim().toLowerCase();
    return name !== 'domain';
  });
  return kept.join('; ');
}

function swapOrigin(value, fromOrigin, toOrigin) {
  if (typeof value !== 'string' || !fromOrigin || !toOrigin) return value;
  if (value === fromOrigin || value.startsWith(`${fromOrigin}/`)) {
    return toOrigin + value.slice(fromOrigin.length);
  }
  return value;
}

/** Authorize URLs carry redirectUrl=app://… which the API rejects (https or dev http only). */
function rewriteAuthorizeUrl(urlString, publicOrigin) {
  let url;
  try {
    url = new URL(urlString);
  } catch (_) {
    return urlString;
  }
  let changed = false;
  for (const key of ['redirectUrl', 'redirect_uri']) {
    const current = url.searchParams.get(key);
    const next = swapOrigin(current, APP_ORIGIN, publicOrigin);
    if (next && next !== current) {
      url.searchParams.set(key, next);
      changed = true;
    }
  }
  return changed ? url.toString() : urlString;
}

function rewriteJsonValue(value, publicOrigin) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => rewriteJsonValue(item, publicOrigin));
  const copy = { ...value };
  for (const key of ['redirectUri', 'redirectUrl', 'redirect_uri']) {
    if (typeof copy[key] === 'string') copy[key] = swapOrigin(copy[key], APP_ORIGIN, publicOrigin);
  }
  return copy;
}

function rewriteRequestBody(buffer, contentType, publicOrigin) {
  if (!buffer || !buffer.length || buffer.length > REWRITE_BODY_LIMIT) return buffer;
  const type = String(contentType || '').toLowerCase();
  if (!type.includes('json')) return buffer;
  try {
    const parsed = JSON.parse(buffer.toString('utf8'));
    const next = rewriteJsonValue(parsed, publicOrigin);
    return Buffer.from(JSON.stringify(next));
  } catch (_) {
    return buffer;
  }
}

/** Map a redirect back to the registered portal origin onto the bundled origin. */
function rewriteLocation(location, publicOrigin) {
  if (!location || !publicOrigin) return location;
  return swapOrigin(location, publicOrigin.replace(/\/$/, ''), APP_ORIGIN);
}

function listSetCookies(headers) {
  if (headers && typeof headers.getSetCookie === 'function') {
    const list = headers.getSetCookie();
    if (Array.isArray(list) && list.length) return list;
  }
  const raw = headers && typeof headers.get === 'function' ? headers.get('set-cookie') : null;
  return raw ? [raw] : [];
}

module.exports = {
  HOP_BY_HOP,
  matchProxy,
  buildUpstreamUrl,
  rewriteSetCookie,
  rewriteAuthorizeUrl,
  rewriteRequestBody,
  rewriteLocation,
  rewriteJsonValue,
  swapOrigin,
  listSetCookies,
};
