'use strict';

const crypto = require('crypto');
const { getDomain } = require('tldts-experimental');

/**
 * Passkey provider of the web tabs, main-process side (docs/passkeys-provider.md).
 *
 * Lasco Desktop answers `navigator.credentials.create` / `.get` of the sites opened in its web tabs with
 * passkeys stored in the person's end-to-end encrypted Lasco Vault, like 1Password or Bitwarden do in a browser.
 *
 * - The page side (password-preload.js) wraps `navigator.credentials` in the page's main world and forwards the
 *   `publicKey` options here. Nothing else of Electron is reachable from the page.
 * - This controller owns everything the page must not decide: the origin (read from the frame, never from the
 *   payload), the rpId check (registrable-domain rule of WebAuthn), and `clientDataJSON`.
 * - The portal (trusted main window) asks the person, verifies them with the OS (Touch ID, Windows Hello), decrypts
 *   the passkey and signs. The private key never comes to Desktop: only the authenticator data and the signature
 *   do, and they are checked against the rpId before going back to the page.
 * - Without the portal (disabled, no Vault, older portal), when the portal answers `fallback`, or for requests it
 *   cannot serve, the page gets Chromium's own WebAuthn (security key, phone).
 */

const MIN_TIMEOUT_MS = 30 * 1000;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const LOCAL_HOST = /^(localhost|.+\.localhost|.+\.test)$/i;
const B64URL = /^[A-Za-z0-9_-]*$/;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const MAX_CREDENTIAL_LIST = 64;
const FLAG_UP = 0x01;

function cleanString(value, max) {
  return typeof value === 'string' && value.length <= max ? value : null;
}

function b64url(value, { min = 0, max = 4096 } = {}) {
  if (typeof value !== 'string' || !B64URL.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length >= min && bytes.length <= max ? value : null;
}

/** Origin of the page frame: https, or http on a local development host. Null otherwise. */
function passkeyOriginOf(url) {
  let parsed;
  try {
    parsed = new URL(String(url || ''));
  } catch (_) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOCAL_HOST.test(host))) {
    if (!host || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return null;
    return { origin: parsed.origin, host };
  }
  return null;
}

function normalizeRpId(raw) {
  if (typeof raw !== 'string') return null;
  const host = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253 || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return null;
  return host.split('.').every((label) => LABEL.test(label)) ? host : null;
}

function registrableDomainOf(host) {
  try {
    return getDomain(host, { allowPrivateDomains: true }) || null;
  } catch (_) {
    return null;
  }
}

/**
 * WebAuthn rule: the rpId is the page's host or one of its parent domains, never above its registrable domain
 * (`example.co.uk` yes, `co.uk` no; `jane.github.io` yes, `github.io` no).
 */
function rpIdAllowedForHost(rpId, host) {
  if (!rpId || !host) return false;
  if (rpId === host) return true;
  if (!host.endsWith(`.${rpId}`)) return false;
  if (LOCAL_HOST.test(host)) return LOCAL_HOST.test(rpId) && rpId !== 'test';
  const registrable = registrableDomainOf(host);
  return Boolean(registrable) && (rpId === registrable || rpId.endsWith(`.${registrable}`));
}

function credentialIds(list) {
  if (!Array.isArray(list)) return [];
  return list
    .slice(0, MAX_CREDENTIAL_LIST)
    .filter((item) => item && (item.type === undefined || item.type === 'public-key'))
    .map((item) => b64url(item.id, { min: 1, max: 1023 }))
    .filter(Boolean);
}

/**
 * Options of the page, already turned into JSON by the page script (buffers in base64url). Untrusted: every field
 * is checked; anything odd makes the request go to Chromium's own WebAuthn.
 */
function parseRequest(kind, publicKey, host) {
  if (!publicKey || typeof publicKey !== 'object') return null;
  const challenge = b64url(publicKey.challenge, { min: 16, max: 1024 });
  if (!challenge) return null;
  const timeout = Number.isFinite(publicKey.timeout) ? publicKey.timeout : DEFAULT_TIMEOUT_MS;
  const base = { challenge, timeoutMs: Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, timeout)) };
  const uv = (value) => (value === 'required' || value === 'discouraged' ? value : 'preferred');
  if (kind === 'create') {
    const rp = publicKey.rp && typeof publicKey.rp === 'object' ? publicKey.rp : {};
    const rpId = rp.id === undefined ? host : normalizeRpId(rp.id);
    const user = publicKey.user && typeof publicKey.user === 'object' ? publicKey.user : null;
    const userId = user ? b64url(user.id, { min: 1, max: 64 }) : null;
    if (!rpId || !userId) return null;
    const selection = publicKey.authenticatorSelection && typeof publicKey.authenticatorSelection === 'object' ? publicKey.authenticatorSelection : {};
    const params = Array.isArray(publicKey.pubKeyCredParams)
      ? publicKey.pubKeyCredParams
          .slice(0, 20)
          .filter((p) => p && Number.isInteger(p.alg))
          .map((p) => ({ type: typeof p.type === 'string' ? p.type : 'public-key', alg: p.alg }))
      : [];
    return {
      ...base,
      rpId,
      rpName: cleanString(rp.name, 200) || '',
      user: {
        id: userId,
        name: cleanString(user.name, 320) || '',
        displayName: cleanString(user.displayName, 320) || '',
      },
      pubKeyCredParams: params,
      excludeCredentialIds: credentialIds(publicKey.excludeCredentials),
      userVerification: uv(selection.userVerification),
      residentKey: selection.residentKey === 'discouraged' || selection.residentKey === 'required' ? selection.residentKey : 'preferred',
      credProps: Boolean(publicKey.extensions && publicKey.extensions.credProps === true),
    };
  }
  const rpId = publicKey.rpId === undefined ? host : normalizeRpId(publicKey.rpId);
  if (!rpId) return null;
  return {
    ...base,
    rpId,
    allowCredentialIds: credentialIds(publicKey.allowCredentials),
    userVerification: uv(publicKey.userVerification),
  };
}

/** `clientDataJSON` exactly as Chromium writes it (same key order). */
function buildClientDataJSON(kind, challenge, origin) {
  const json = JSON.stringify({ type: kind === 'create' ? 'webauthn.create' : 'webauthn.get', challenge, origin, crossOrigin: false });
  return Buffer.from(json, 'utf8').toString('base64url');
}

/** The portal's answer must carry authenticator data for this rpId, with the user present. */
function checkCredential(kind, credential, rpId) {
  if (!credential || typeof credential !== 'object' || !credential.response || typeof credential.response !== 'object') return null;
  const id = b64url(credential.id, { min: 16, max: 1023 });
  if (!id || credential.rawId !== id) return null;
  const response = credential.response;
  const authData = b64url(response.authenticatorData, { min: 37, max: 16384 });
  if (!authData) return null;
  const bytes = Buffer.from(authData, 'base64url');
  const rpIdHash = crypto.createHash('sha256').update(rpId).digest();
  if (!bytes.subarray(0, 32).equals(rpIdHash) || (bytes[32] & FLAG_UP) === 0) return null;
  const extensions = credential.clientExtensionResults && typeof credential.clientExtensionResults === 'object' ? credential.clientExtensionResults : {};
  const out = { id, rawId: id, type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {} };
  if (extensions.credProps && extensions.credProps.rk === true) out.clientExtensionResults = { credProps: { rk: true } };
  if (kind === 'create') {
    const attestationObject = b64url(response.attestationObject, { min: 37, max: 16384 });
    const publicKey = b64url(response.publicKey, { min: 32, max: 4096 });
    if (!attestationObject || !publicKey || !Number.isInteger(response.publicKeyAlgorithm)) return null;
    const transports = Array.isArray(response.transports) ? response.transports.filter((t) => typeof t === 'string' && t.length < 20).slice(0, 5) : [];
    out.response = { authenticatorData: authData, attestationObject, publicKey, publicKeyAlgorithm: response.publicKeyAlgorithm, transports };
    return out;
  }
  const signature = b64url(response.signature, { min: 8, max: 1024 });
  const userHandle = response.userHandle == null ? null : b64url(response.userHandle, { min: 1, max: 64 });
  if (!signature || (response.userHandle != null && !userHandle)) return null;
  out.response = { authenticatorData: authData, signature, userHandle };
  return out;
}

const RESULT_ERRORS = new Set(['fallback', 'declined', 'invalid-state']);

function createPasskeyController({
  emit,
  isAgentControlled = () => false,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let enabled = false;
  /** requestId → pending ceremony. One per tab: a new request of the tab cancels the previous one. */
  const pending = new Map();

  function finish(requestId, result, { notifyPortal = false } = {}) {
    const entry = pending.get(requestId);
    if (!entry) return false;
    pending.delete(requestId);
    clearTimer(entry.timer);
    if (notifyPortal) emit('browser-tab-passkey-cancel', { requestId, tabId: entry.tabId });
    entry.resolve(JSON.stringify(result));
    return true;
  }

  function cancelTab(tabId, result = { ok: false, error: 'declined' }) {
    for (const [requestId, entry] of [...pending]) {
      if (entry.tabId === tabId) finish(requestId, result, { notifyPortal: true });
    }
  }

  function setEnabled({ enabled: next } = {}) {
    enabled = next === true;
    if (!enabled) for (const requestId of [...pending.keys()]) finish(requestId, { ok: false, error: 'fallback' }, { notifyPortal: true });
    return { ok: true, enabled };
  }

  /**
   * From the page (password-preload.js): `{ kind: 'create' | 'get' | 'probe', id, publicKey }`. Resolves with a JSON
   * string: `{ ok: true, credential }` or `{ ok: false, error: 'fallback' | 'declined' | 'invalid-state' }`.
   */
  function request(tabId, frameUrl, payload) {
    const answer = (result) => Promise.resolve(JSON.stringify(result));
    const kind = payload && payload.kind;
    const page = passkeyOriginOf(frameUrl);
    if (kind === 'probe') return answer({ ok: enabled && Boolean(page) });
    if (kind !== 'create' && kind !== 'get') return answer({ ok: false, error: 'fallback' });
    if (!enabled || !page) return answer({ ok: false, error: 'fallback' });
    const parsed = parseRequest(kind, payload.publicKey, page.host);
    if (!parsed) return answer({ ok: false, error: 'fallback' });
    // A page cannot name another site's rpId: refused like Chromium does (SecurityError).
    if (!rpIdAllowedForHost(parsed.rpId, page.host)) return answer({ ok: false, error: 'security' });
    cancelTab(tabId);
    const requestId = crypto.randomUUID();
    const pageRequestId = cleanString(payload.id, 64) || '';
    const clientDataJSON = buildClientDataJSON(kind, parsed.challenge, page.origin);
    return new Promise((resolve) => {
      const timer = setTimer(() => finish(requestId, { ok: false, error: 'declined' }, { notifyPortal: true }), parsed.timeoutMs);
      pending.set(requestId, { tabId, pageRequestId, kind, rpId: parsed.rpId, clientDataJSON, resolve, timer });
      const { timeoutMs: _t, challenge: _c, ...rest } = parsed;
      emit('browser-tab-passkey-request', {
        requestId,
        tabId,
        type: kind,
        origin: page.origin,
        host: page.host,
        clientDataJSON,
        agentControlled: Boolean(isAgentControlled(tabId)),
        ...rest,
      });
    });
  }

  /** From the page: its AbortSignal fired. */
  function abort(tabId, payload) {
    const pageRequestId = cleanString(payload && payload.id, 64);
    for (const [requestId, entry] of [...pending]) {
      if (entry.tabId === tabId && (!pageRequestId || entry.pageRequestId === pageRequestId)) {
        finish(requestId, { ok: false, error: 'declined' }, { notifyPortal: true });
      }
    }
  }

  /** Portal: answer of a ceremony. */
  function respond({ requestId, result } = {}) {
    const entry = typeof requestId === 'string' ? pending.get(requestId) : null;
    if (!entry) return { ok: false, error: 'expired' };
    if (!result || typeof result !== 'object') return { ok: false, error: 'invalid-result' };
    if (result.ok !== true) {
      finish(requestId, { ok: false, error: RESULT_ERRORS.has(result.error) ? result.error : 'declined' });
      return { ok: true };
    }
    const credential = checkCredential(entry.kind, result.credential, entry.rpId);
    if (!credential) {
      finish(requestId, { ok: false, error: 'declined' });
      return { ok: false, error: 'invalid-credential' };
    }
    credential.response.clientDataJSON = entry.clientDataJSON;
    finish(requestId, { ok: true, credential });
    return { ok: true };
  }

  return {
    setEnabled,
    isEnabled: () => enabled,
    request,
    abort,
    respond,
    /** Tab closed, navigated or put to sleep: its ceremony is over. */
    forgetTab: (tabId) => cancelTab(tabId),
    pendingCount: () => pending.size,
  };
}

/** Canaux ouverts aux pages web par password-preload.js (barrière IPC, docs/security.md). */
const PASSKEY_PAGE_CHANNELS = ['lasco-pk:request', 'lasco-pk:abort'];

module.exports = {
  PASSKEY_PAGE_CHANNELS,
  createPasskeyController,
  passkeyOriginOf,
  rpIdAllowedForHost,
  parseRequest,
  buildClientDataJSON,
  checkCredential,
};
