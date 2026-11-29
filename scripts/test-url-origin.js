'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { urlOrigin, sameOrigin } = require('../src/url-origin');
const { isTrustedHostOpsSender } = require('../src/host-ops/trust');
const { APP_ORIGIN } = require('../src/bundled-front/constants');

describe('urlOrigin (front embarqué app://)', () => {
  it('donne une vraie origine au schéma du front embarqué', () => {
    assert.equal(new URL(`${APP_ORIGIN}/ws/ent`).origin, 'null');
    assert.equal(urlOrigin(`${APP_ORIGIN}/ws/ent?x=1#y`), APP_ORIGIN);
    assert.equal(urlOrigin(new URL(`${APP_ORIGIN}/`)), APP_ORIGIN);
  });
  it('garde les origines web et refuse les URL sans hôte', () => {
    assert.equal(urlOrigin('https://app.lascoapp.com/a'), 'https://app.lascoapp.com');
    assert.equal(urlOrigin('http://localhost:3001/a'), 'http://localhost:3001');
    assert.equal(urlOrigin('file:///x'), null);
    assert.equal(urlOrigin('data:text/html,x'), null);
    assert.equal(urlOrigin('pas une url'), null);
  });
  it('deux schémas inconnus ne sont plus la même origine', () => {
    assert.equal(sameOrigin('foo://a/x', 'bar://b/y'), false);
    assert.equal(sameOrigin('foo://a/x', `${APP_ORIGIN}/`), false);
    assert.equal(sameOrigin(`${APP_ORIGIN}/a`, `${APP_ORIGIN}/b`), true);
    assert.equal(sameOrigin('file:///a', 'file:///b'), false);
  });
  it('opérations sur l’ordinateur : le front embarqué est accepté', () => {
    const base = { isMainWindow: true, isMainFrame: true, allowedOrigins: [APP_ORIGIN] };
    assert.equal(isTrustedHostOpsSender({ ...base, frameUrl: `${APP_ORIGIN}/ws/ent/code` }), true);
    assert.equal(isTrustedHostOpsSender({ ...base, frameUrl: 'app://evil.example/' }), false);
    assert.equal(isTrustedHostOpsSender({ ...base, frameUrl: 'file:///x' }), false);
  });
});
