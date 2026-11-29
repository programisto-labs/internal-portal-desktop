'use strict';

const crypto = require('crypto');

/**
 * Same script policy as the portal proxy (`buildScriptContentSecurityPolicy`),
 * with a fresh nonce per HTML response. Styles, images and connections stay
 * unrestricted: the portal CSP does not set those directives.
 */
const SCRIPT_HOSTS = [
  'https://cdn.jsdelivr.net',
  'https://cdnjs.cloudflare.com',
  'https://unpkg.com',
  'https://browser.sentry-cdn.com',
  'https://*.posthog.com',
  'https://t.programisto.fr',
];

function createNonce() {
  return crypto.randomBytes(16).toString('base64');
}

function applyNonce(html, nonce) {
  return String(html).replace(/nonce="[^"]*"/g, `nonce="${nonce}"`);
}

function buildContentSecurityPolicy(nonce) {
  const scriptSrc = ["'self'", `'nonce-${nonce}'`, "'wasm-unsafe-eval'", ...SCRIPT_HOSTS];
  return [
    `script-src ${scriptSrc.join(' ')}`,
    "worker-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

function securityHeaders(nonce) {
  return {
    'content-security-policy': buildContentSecurityPolicy(nonce),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'SAMEORIGIN',
    'cache-control': 'no-store',
  };
}

module.exports = {
  SCRIPT_HOSTS,
  createNonce,
  applyNonce,
  buildContentSecurityPolicy,
  securityHeaders,
};
