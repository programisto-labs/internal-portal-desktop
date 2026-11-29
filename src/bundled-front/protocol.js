'use strict';

const path = require('path');
const { APP_HOST, APP_ORIGIN, SHELL_FILE } = require('./constants');
const { navigationRedirect } = require('./redirects');
const {
  HOP_BY_HOP,
  matchProxy,
  buildUpstreamUrl,
  rewriteSetCookie,
  rewriteAuthorizeUrl,
  rewriteRequestBody,
  rewriteLocation,
  listSetCookies,
} = require('./proxy');
const { createNonce, applyNonce, securityHeaders } = require('./csp');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.xml': 'application/xml',
};

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

function hasExtension(pathname) {
  const base = pathname.split('/').pop() || '';
  return base.includes('.');
}

/**
 * Map a URL path onto a file inside `root`. Rejects traversal.
 * @returns {string | null}
 */
function safeFilePath(root, pathname) {
  let decoded = pathname || '/';
  try {
    decoded = decodeURIComponent(decoded);
  } catch (_) {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const relative = decoded.replace(/^\/+/, '');
  if (!relative) return null;
  const rootResolved = path.resolve(root);
  const full = path.resolve(rootResolved, relative);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) return null;
  return full;
}

function headerEntries(headers) {
  const out = new Headers();
  if (!headers) return out;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value, key) => {
      if (!HOP_BY_HOP.has(key.toLowerCase())) out.append(key, value);
    });
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (!HOP_BY_HOP.has(key.toLowerCase()) && value != null) out.set(key, String(value));
  }
  return out;
}

/**
 * @param {{
 *   root: string,
 *   apiBase: string,
 *   publicOrigin: string,
 *   readFile: (file: string) => Promise<Buffer | null>,
 *   fetchImpl: (url: string, init: RequestInit) => Promise<Response>,
 *   nonce?: () => string,
 * }} deps
 */
function createRequestHandler(deps) {
  const nonceOf = deps.nonce || createNonce;
  const publicOrigin = String(deps.publicOrigin || '').replace(/\/+$/, '');

  return async function handle(request) {
    let url;
    try {
      url = new URL(request.url);
    } catch (_) {
      return new Response('Bad URL', { status: 400 });
    }
    if (url.protocol !== 'app:' || url.hostname !== APP_HOST) {
      return new Response('Not found', { status: 404 });
    }

    const proxy = matchProxy(url.pathname);
    if (proxy) return proxyRequest(request, url, proxy.prefix, deps, publicOrigin);

    const isRoot = url.pathname === '/' || url.pathname === '';
    const filePath = isRoot ? null : safeFilePath(deps.root, url.pathname);
    if (!isRoot && !filePath) return new Response('Bad path', { status: 400 });
    if (filePath) {
      const file = await deps.readFile(filePath);
      if (file) return fileResponse(filePath, file);
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Not found', { status: 404 });
    }

    const redirectPath = navigationRedirect(url.pathname, url.search);
    if (redirectPath) {
      return new Response(null, {
        status: 302,
        headers: {
          location: `${APP_ORIGIN}${redirectPath}`,
          'cache-control': 'no-store',
        },
      });
    }

    if (hasExtension(url.pathname)) return new Response('Not found', { status: 404 });
    return shellResponse(deps, nonceOf);
  };
}

function fileResponse(filePath, body) {
  const immutable = filePath.includes(`${path.sep}assets${path.sep}`);
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': contentType(filePath),
      'x-content-type-options': 'nosniff',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    },
  });
}

async function shellResponse(deps, nonceOf) {
  const shellPath = safeFilePath(deps.root, `/${SHELL_FILE}`);
  const file = shellPath ? await deps.readFile(shellPath) : null;
  if (!file) return new Response('Bundle shell missing', { status: 500 });
  const nonce = nonceOf();
  const html = applyNonce(file.toString('utf8'), nonce);
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      ...securityHeaders(nonce),
    },
  });
}

async function proxyRequest(request, url, prefix, deps, publicOrigin) {
  let target = buildUpstreamUrl(deps.apiBase, url.pathname, url.search, prefix);
  target = rewriteAuthorizeUrl(target, publicOrigin);
  const headers = headerEntries(request.headers);
  headers.delete('origin');
  headers.delete('referer');
  let body;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const raw = Buffer.from(await request.arrayBuffer());
    const rewritten = rewriteRequestBody(raw, headers.get('content-type'), publicOrigin);
    body = rewritten;
    if (rewritten && rewritten.length !== raw.length) headers.delete('content-length');
  }
  let upstream;
  try {
    upstream = await deps.fetchImpl(target, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
    });
  } catch (error) {
    return Response.json(
      { message: 'API injoignable' },
      { status: 502, headers: { 'cache-control': 'no-store' } },
    );
  }
  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower === 'content-encoding' || lower === 'set-cookie') return;
    if (lower === 'location') {
      responseHeaders.set('location', rewriteLocation(value, publicOrigin));
      return;
    }
    responseHeaders.append(key, value);
  });
  for (const cookie of listSetCookies(upstream.headers)) {
    const rewritten = rewriteSetCookie(cookie);
    if (rewritten) responseHeaders.append('set-cookie', rewritten);
  }
  const payload = request.method === 'HEAD' ? null : Buffer.from(await upstream.arrayBuffer());
  return new Response(payload, { status: upstream.status, headers: responseHeaders });
}

module.exports = {
  contentType,
  safeFilePath,
  hasExtension,
  createRequestHandler,
};
