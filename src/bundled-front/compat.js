'use strict';

const { CLIENT_COMPAT_PATH, FRONT_COMPAT } = require('./constants');

/**
 * Proposed contract (the API does not expose this yet):
 *
 *   GET {apiBase}/desktop/client-compat
 *   200 { "apiVersion": "<string>", "minFrontCompat": <integer> }
 *
 * `minFrontCompat` is compared to `compat` in the bundled front-manifest.
 * 404, a body without a number, or a network failure does not reject the bundle:
 * offline startup must still show the shell. Only an explicit higher requirement
 * falls back to the remote web app.
 */

function normalizeManifest(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const compat = Number(source.compat);
  return {
    compat: Number.isInteger(compat) && compat >= 0 ? compat : FRONT_COMPAT,
    version: typeof source.version === 'string' ? source.version : 'unknown',
    sha: typeof source.sha === 'string' ? source.sha : 'unknown',
    builtAt: typeof source.builtAt === 'string' ? source.builtAt : '',
    ref: typeof source.ref === 'string' ? source.ref : '',
  };
}

function compatUrl(apiBase) {
  return `${String(apiBase || '').replace(/\/+$/, '')}${CLIENT_COMPAT_PATH}`;
}

/**
 * @param {{ status: number, body: unknown } | { error: true }} result
 */
function interpretCompatResponse(result) {
  if (!result || result.error) return { kind: 'unreachable' };
  if (result.status === 404) return { kind: 'absent' };
  if (result.status < 200 || result.status >= 300) return { kind: 'error', status: result.status };
  const body = result.body && typeof result.body === 'object' ? result.body : {};
  const min = Number(body.minFrontCompat);
  if (!Number.isInteger(min) || min < 0) return { kind: 'absent' };
  return {
    kind: 'ok',
    minFrontCompat: min,
    apiVersion: typeof body.apiVersion === 'string' ? body.apiVersion : '',
  };
}

/**
 * @param {{ bundlePresent: boolean, manifestCompat: number, compat: { kind: string, minFrontCompat?: number } }} input
 */
function decideFront(input) {
  if (!input.bundlePresent) return { mode: 'remote', reason: 'missing-bundle' };
  const compat = input.compat || { kind: 'unreachable' };
  if (compat.kind === 'ok' && input.manifestCompat < compat.minFrontCompat) {
    return {
      mode: 'remote',
      reason: 'incompatible',
      bundledCompat: input.manifestCompat,
      minFrontCompat: compat.minFrontCompat,
      apiVersion: compat.apiVersion || '',
    };
  }
  const reason = compat.kind === 'ok' ? 'compatible' : `compat-${compat.kind}`;
  return { mode: 'bundled', reason };
}

module.exports = {
  normalizeManifest,
  compatUrl,
  interpretCompatResponse,
  decideFront,
};
