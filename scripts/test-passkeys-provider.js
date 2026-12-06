'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {
  createPasskeyController,
  passkeyOriginOf,
  rpIdAllowedForHost,
  parseRequest,
  buildClientDataJSON,
  checkCredential,
  PASSKEY_PAGE_CHANNELS,
} = require('../src/browser-tabs/passkeys');
const { PRIVATE_DENIED_TAB_METHODS } = require('../src/private-window/rules');

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const CHALLENGE = b64(crypto.randomBytes(32));

function authData(rpId, flags = 0x1d) {
  return b64(Buffer.concat([crypto.createHash('sha256').update(rpId).digest(), Buffer.from([flags, 0, 0, 0, 0])]));
}

function setup({ agent = false } = {}) {
  const events = [];
  const timers = [];
  const controller = createPasskeyController({
    emit: (channel, payload) => events.push({ channel, payload }),
    isAgentControlled: () => agent,
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => undefined,
  });
  return { controller, events, timers };
}

const createPayload = (extra = {}) => ({
  kind: 'create',
  id: 'pk1',
  publicKey: {
    rp: { id: 'example.com', name: 'Example' },
    user: { id: b64(Buffer.from('user-1')), name: 'ana@example.com', displayName: 'Ana' },
    challenge: CHALLENGE,
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    ...extra,
  },
});

describe('passkey origin and rpId rules', () => {
  it('serves https pages and local development hosts only', () => {
    assert.deepEqual(passkeyOriginOf('https://login.example.com/x?y'), { origin: 'https://login.example.com', host: 'login.example.com' });
    assert.equal(passkeyOriginOf('http://example.com/'), null);
    assert.equal(passkeyOriginOf('http://localhost:3001/').host, 'localhost');
    assert.equal(passkeyOriginOf('file:///etc/passwd'), null);
    assert.equal(passkeyOriginOf('chrome-extension://abc/page.html'), null);
  });

  it('accepts the host or a parent up to the registrable domain', () => {
    assert.equal(rpIdAllowedForHost('example.com', 'login.example.com'), true);
    assert.equal(rpIdAllowedForHost('login.example.com', 'login.example.com'), true);
    assert.equal(rpIdAllowedForHost('other.com', 'login.example.com'), false);
    assert.equal(rpIdAllowedForHost('com', 'example.com'), false);
    assert.equal(rpIdAllowedForHost('co.uk', 'shop.acme.co.uk'), false);
    assert.equal(rpIdAllowedForHost('acme.co.uk', 'shop.acme.co.uk'), true);
    assert.equal(rpIdAllowedForHost('sub.login.example.com', 'login.example.com'), false);
  });

  it('builds clientDataJSON like Chromium', () => {
    const json = JSON.parse(Buffer.from(buildClientDataJSON('get', CHALLENGE, 'https://example.com'), 'base64url').toString());
    assert.deepEqual(json, { type: 'webauthn.get', challenge: CHALLENGE, origin: 'https://example.com', crossOrigin: false });
  });

  it('parses and bounds a request', () => {
    assert.equal(parseRequest('create', { challenge: 'short' }, 'example.com'), null);
    const parsed = parseRequest('get', { challenge: CHALLENGE, timeout: 1 }, 'example.com');
    assert.equal(parsed.rpId, 'example.com');
    assert.equal(parsed.timeoutMs, 30000);
  });
});

describe('passkey controller', () => {
  it('falls back to Chromium while disabled', async () => {
    const { controller, events } = setup();
    assert.deepEqual(JSON.parse(await controller.request('t1', 'https://example.com/', createPayload())), { ok: false, error: 'fallback' });
    assert.deepEqual(JSON.parse(await controller.request('t1', 'https://example.com/', { kind: 'probe' })), { ok: false });
    assert.equal(events.length, 0);
  });

  it('refuses another site rpId with SecurityError', async () => {
    const { controller } = setup();
    controller.setEnabled({ enabled: true });
    const answer = await controller.request('t1', 'https://example.com/', createPayload({ rp: { id: 'evil.com' } }));
    assert.deepEqual(JSON.parse(answer), { ok: false, error: 'security' });
  });

  it('asks the portal with the origin it read itself, and returns a checked credential', async () => {
    const { controller, events } = setup({ agent: true });
    controller.setEnabled({ enabled: true });
    const pending = controller.request('t1', 'https://login.example.com/signup', createPayload());
    assert.equal(events.length, 1);
    const req = events[0].payload;
    assert.equal(events[0].channel, 'browser-tab-passkey-request');
    assert.equal(req.origin, 'https://login.example.com');
    assert.equal(req.rpId, 'example.com');
    assert.equal(req.agentControlled, true);
    assert.equal(req.challenge, undefined);
    const credentialId = b64(crypto.randomBytes(16));
    // A credential for another rpId is refused.
    const bad = controller.respond({
      requestId: req.requestId,
      result: {
        ok: true,
        credential: {
          id: credentialId,
          rawId: credentialId,
          response: { authenticatorData: authData('evil.com'), attestationObject: authData('x'), publicKey: b64(crypto.randomBytes(64)), publicKeyAlgorithm: -7 },
        },
      },
    });
    assert.deepEqual(bad, { ok: false, error: 'invalid-credential' });
    assert.deepEqual(JSON.parse(await pending), { ok: false, error: 'declined' });
    assert.deepEqual(controller.respond({ requestId: req.requestId, result: { ok: false } }), { ok: false, error: 'expired' });
  });

  it('assertion: clientDataJSON comes from Desktop, never from the portal', async () => {
    const { controller, events } = setup();
    controller.setEnabled({ enabled: true });
    const pending = controller.request('t1', 'https://example.com/', { kind: 'get', id: 'g1', publicKey: { challenge: CHALLENGE } });
    const req = events[0].payload;
    const credentialId = b64(crypto.randomBytes(16));
    const answer = controller.respond({
      requestId: req.requestId,
      result: {
        ok: true,
        credential: {
          id: credentialId,
          rawId: credentialId,
          response: { authenticatorData: authData('example.com'), signature: b64(crypto.randomBytes(70)), userHandle: b64('u1'), clientDataJSON: 'forged' },
        },
      },
    });
    assert.deepEqual(answer, { ok: true });
    const result = JSON.parse(await pending);
    assert.equal(result.ok, true);
    assert.equal(result.credential.response.clientDataJSON, req.clientDataJSON);
  });

  it('requires user presence', () => {
    const credentialId = b64(crypto.randomBytes(16));
    const credential = { id: credentialId, rawId: credentialId, response: { authenticatorData: authData('example.com', 0x04), signature: b64(crypto.randomBytes(70)) } };
    assert.equal(checkCredential('get', credential, 'example.com'), null);
  });

  it('one ceremony per tab, cancelled on abort, navigation and timeout', async () => {
    const { controller, events, timers } = setup();
    controller.setEnabled({ enabled: true });
    const first = controller.request('t1', 'https://example.com/', createPayload());
    const second = controller.request('t1', 'https://example.com/', { kind: 'get', id: 'g2', publicKey: { challenge: CHALLENGE } });
    assert.deepEqual(JSON.parse(await first), { ok: false, error: 'declined' });
    assert.ok(events.some((e) => e.channel === 'browser-tab-passkey-cancel'));
    controller.abort('t1', { id: 'g2' });
    assert.deepEqual(JSON.parse(await second), { ok: false, error: 'declined' });
    const third = controller.request('t1', 'https://example.com/', createPayload());
    controller.forgetTab('t1');
    assert.deepEqual(JSON.parse(await third), { ok: false, error: 'declined' });
    const fourth = controller.request('t2', 'https://example.com/', createPayload());
    timers[timers.length - 1]();
    assert.deepEqual(JSON.parse(await fourth), { ok: false, error: 'declined' });
    assert.equal(controller.pendingCount(), 0);
  });

  it('is open to web pages by the IPC gate and closed to private windows', () => {
    assert.deepEqual(PASSKEY_PAGE_CHANNELS, ['lasco-pk:request', 'lasco-pk:abort']);
    for (const method of ['passkeySetEnabled', 'passkeyRespond', 'passwordFillOneTimeCode']) {
      assert.ok(PRIVATE_DENIED_TAB_METHODS.has ? PRIVATE_DENIED_TAB_METHODS.has(method) : PRIVATE_DENIED_TAB_METHODS.includes(method));
    }
  });
});

describe('page shim (navigator.credentials)', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/browser-tabs/password-preload.js'), 'utf8');
  const shim = source.slice(source.indexOf('// passkey-shim:start'), source.indexOf('// passkey-shim:end'));

  function page(answer) {
    const calls = { native: [], requests: [], aborts: [] };
    const context = {
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
      atob: (s) => Buffer.from(s, 'base64').toString('binary'),
      DOMException: class DOMException extends Error {
        constructor(message, name) {
          super(message);
          this.name = name;
        }
      },
      ArrayBuffer,
      Uint8Array,
      JSON,
      Promise,
      Date,
      String,
      Object,
      Array,
    };
    context.window = context;
    context.top = context;
    context.navigator = {
      credentials: {
        create: async (o) => {
          calls.native.push(['create', o]);
          return 'native';
        },
        get: async (o) => {
          calls.native.push(['get', o]);
          return 'native';
        },
      },
    };
    vm.createContext(context);
    vm.runInContext(`${shim}\ninstallPasskeyShim(__request, __abort);`, Object.assign(context, {
      __request: async (payload) => {
        calls.requests.push(payload);
        return JSON.stringify(answer(payload));
      },
      __abort: (id) => calls.aborts.push(id),
    }));
    return { navigator: context.navigator, calls };
  }

  const options = () => ({ publicKey: { challenge: new Uint8Array(32).fill(7), rpId: 'example.com' } });

  it('falls back to the native call', async () => {
    const { navigator, calls } = page(() => ({ ok: false, error: 'fallback' }));
    assert.equal(await navigator.credentials.get(options()), 'native');
    assert.equal(calls.requests[0].publicKey.challenge, b64(new Uint8Array(32).fill(7)));
    assert.equal(calls.native.length, 1);
  });

  it('leaves conditional mediation and non-passkey calls to Chromium', async () => {
    const { navigator, calls } = page(() => ({ ok: false, error: 'declined' }));
    assert.equal(await navigator.credentials.get({ ...options(), mediation: 'conditional' }), 'native');
    assert.equal(await navigator.credentials.get({ password: true }), 'native');
    assert.equal(calls.requests.length, 0);
  });

  it('maps errors to WebAuthn exceptions', async () => {
    const declined = page(() => ({ ok: false, error: 'declined' }));
    await assert.rejects(declined.navigator.credentials.get(options()), { name: 'NotAllowedError' });
    const exists = page(() => ({ ok: false, error: 'invalid-state' }));
    await assert.rejects(exists.navigator.credentials.get(options()), { name: 'InvalidStateError' });
    const security = page(() => ({ ok: false, error: 'security' }));
    await assert.rejects(security.navigator.credentials.get(options()), { name: 'SecurityError' });
  });

  it('builds a PublicKeyCredential-like object from the answer', async () => {
    const credentialId = b64(crypto.randomBytes(16));
    const { navigator } = page(() => ({
      ok: true,
      credential: {
        id: credentialId,
        rawId: credentialId,
        response: { clientDataJSON: b64('{}'), authenticatorData: authData('example.com'), signature: b64('sig'), userHandle: b64('u1') },
      },
    }));
    const credential = await navigator.credentials.get(options());
    assert.equal(credential.id, credentialId);
    assert.equal(credential.type, 'public-key');
    assert.equal(Buffer.from(credential.response.userHandle).toString(), 'u1');
    assert.equal(credential.toJSON().id, credentialId);
  });
});
