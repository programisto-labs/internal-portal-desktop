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

/** Office engines are not in the client build. The portal origin serves them (not the public API). */
function isArtcraftPath(pathname) {
  return pathname === '/artcraft' || pathname.startsWith('/artcraft/');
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
  isArtcraftPath,
  buildUpstreamUrl,
  rewriteSetCookie,
  rewriteLocation,
  swapOrigin,
  listSetCookies,
};
