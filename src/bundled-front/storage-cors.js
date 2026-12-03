'use strict';

const { APP_ORIGIN } = require('./constants');

const ALLOWED_METHODS = ['GET', 'HEAD', 'PUT', 'OPTIONS'];
const ALLOWED_REQUEST_HEADERS = ['content-type'];

function isSafeLabel(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9.-]{0,62}$/.test(value);
}

function hostnameOf(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return url.hostname.toLowerCase();
  } catch (_) {
    return '';
  }
}

/**
 * Hostnames that may receive signed storage traffic.
 * Bucket + region yield only that bucket's virtual-hosted S3 name.
 * An API host is removed even if it was listed.
 */
function storageHostsFromConfig(config = {}) {
  const apiHost = hostnameOf(config.apiBase);
  const hosts = new Set();
  const add = (host) => {
    const name = hostnameOf(host);
    if (!name || name === apiHost) return;
    hosts.add(name);
  };
  for (const part of String(config.hosts || '').split(',')) add(part);
  const bucket = String(config.bucket || '').trim().toLowerCase();
  const region = String(config.region || '').trim().toLowerCase();
  if (isSafeLabel(bucket) && isSafeLabel(region)) {
    add(`${bucket}.s3.${region}.amazonaws.com`);
  }
  const endpointHost = hostnameOf(config.endpoint);
  if (endpointHost) add(endpointHost);
  return [...hosts];
}

/** Bucket of the production portal. A packaged app gets no storage env, so it needs a default. */
const PRODUCTION_STORAGE = Object.freeze({ bucket: 'pgmsto-internal-portal-production', region: 'eu-west-3' });

function storageConfigFromEnv(env = {}, options = {}) {
  const config = {
    bucket: env.LASCO_STORAGE_BUCKET || env.S3_BUCKET || env.AWS_S3_BUCKET || '',
    region: env.LASCO_STORAGE_REGION || env.AWS_REGION || '',
    endpoint: env.LASCO_STORAGE_ENDPOINT || env.S3_ENDPOINT || '',
    hosts: env.LASCO_STORAGE_HOSTS || '',
    apiBase: env.LASCO_API_BASE_URL || '',
  };
  // Without it, every signed S3 read from app:// fails CORS (previews, ArtCraft, PDF viewer).
  if (!options.isDev && !config.bucket && !config.endpoint && !config.hosts) {
    config.bucket = PRODUCTION_STORAGE.bucket;
    config.region = PRODUCTION_STORAGE.region;
  }
  return config;
}

function requestHeaderNames(requestHeaders) {
  const asked = [];
  if (!requestHeaders) return asked;
  const raw = requestHeaders['access-control-request-headers'] || requestHeaders['Access-Control-Request-Headers'];
  const value = Array.isArray(raw) ? raw.join(',') : raw;
  if (!value) return asked;
  for (const part of String(value).split(',')) {
    const name = part.trim().toLowerCase();
    if (ALLOWED_REQUEST_HEADERS.includes(name)) asked.push(name);
  }
  return asked;
}

/**
 * @returns {null | { headers: Record<string, string[]>, statusLine?: string }}
 * null means leave the response untouched.
 */
function storageCorsPatch(details, options = {}) {
  const allowlist = new Set((options.allowlist || []).map((host) => host.toLowerCase()));
  const appOrigin = options.appOrigin || APP_ORIGIN;
  let url;
  try {
    url = new URL(details.url);
  } catch (_) {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  if (!allowlist.has(host)) return null;
  const method = String(details.method || 'GET').toUpperCase();
  if (!ALLOWED_METHODS.includes(method)) return null;

  const headers = {
    'access-control-allow-origin': [appOrigin],
  };
  if (method === 'OPTIONS') {
    const requested = requestHeaderNames(details.requestHeaders);
    headers['access-control-allow-methods'] = ['GET, HEAD, PUT'];
    headers['access-control-allow-headers'] = [requested.length ? requested.join(', ') : 'content-type'];
    headers['access-control-max-age'] = ['600'];
    return { headers, statusLine: 'HTTP/1.1 204 No Content' };
  }
  return { headers };
}

/**
 * Apply a patch onto Electron response headers. Drops credentialed CORS.
 * @param {Record<string, string | string[]>} responseHeaders
 */
function applyStorageCorsHeaders(responseHeaders, patch) {
  const next = {};
  for (const [key, value] of Object.entries(responseHeaders || {})) {
    const lower = key.toLowerCase();
    if (lower === 'access-control-allow-credentials') continue;
    if (lower === 'access-control-allow-origin') continue;
    if (lower === 'access-control-allow-methods') continue;
    if (lower === 'access-control-allow-headers') continue;
    next[key] = value;
  }
  for (const [key, value] of Object.entries(patch.headers)) next[key] = value;
  return next;
}

module.exports = {
  ALLOWED_METHODS,
  PRODUCTION_STORAGE,
  storageHostsFromConfig,
  storageConfigFromEnv,
  storageCorsPatch,
  applyStorageCorsHeaders,
};
