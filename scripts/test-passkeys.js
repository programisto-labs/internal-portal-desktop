'use strict';

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('fs');
const path = require('path');
const { appBundlePath, shouldEnablePlatformPasskeys, configurePlatformPasskeys } = require('../src/passkeys');
const { parseDomains, buildPasskeyEntitlements } = require('./prepare-passkeys-signing');

const EXE = '/Applications/Lasco.app/Contents/MacOS/Lasco';
const PROFILE = '/Applications/Lasco.app/Contents/embedded.provisionprofile';

describe('passkeys natives (docs/passkeys.md)', () => {
  it('retrouve le bundle depuis le binaire', () => {
    assert.equal(appBundlePath(EXE), '/Applications/Lasco.app');
    assert.equal(appBundlePath('/usr/bin/electron'), null);
  });

  it("ne s'active que sur l'app macOS empaquetée avec son profil", () => {
    const exists = (p) => p === PROFILE;
    assert.equal(shouldEnablePlatformPasskeys({ platform: 'darwin', isPackaged: true, exePath: EXE, exists, env: {} }), true);
    assert.equal(shouldEnablePlatformPasskeys({ platform: 'darwin', isPackaged: true, exePath: EXE, exists: () => false, env: {} }), false);
    assert.equal(shouldEnablePlatformPasskeys({ platform: 'darwin', isPackaged: false, exePath: EXE, exists, env: {} }), false);
    assert.equal(shouldEnablePlatformPasskeys({ platform: 'win32', isPackaged: true, exePath: EXE, exists, env: {} }), false);
    assert.equal(
      shouldEnablePlatformPasskeys({ platform: 'darwin', isPackaged: true, exePath: EXE, exists, env: { LASCO_DISABLE_PASSKEYS: '1' } }),
      false,
    );
  });

  it('configure Electron une fois, sans jamais lever', () => {
    const calls = [];
    const app = { isPackaged: true, configureWebAuthn: (o) => calls.push(o) };
    assert.equal(configurePlatformPasskeys(app, { platform: 'darwin', exePath: EXE, exists: () => true, env: {} }), true);
    assert.deepEqual(calls, [{ platformPasskeys: true }]);

    const failing = { isPackaged: true, configureWebAuthn: () => { throw new Error('boom'); } };
    assert.equal(configurePlatformPasskeys(failing, { platform: 'darwin', exePath: EXE, exists: () => true, env: {}, log: { warn() {} } }), false);
    assert.equal(configurePlatformPasskeys({ isPackaged: true }, { platform: 'darwin', exePath: EXE, exists: () => true, env: {} }), false);
  });
});

describe('signature avec Associated Domains', () => {
  const base = fs.readFileSync(path.join(__dirname, '..', 'build', 'entitlements.mac.plist'), 'utf8');

  it('ajoute les domaines et garde les entitlements de base', () => {
    const plist = buildPasskeyEntitlements(base, { teamId: '48UZ7QZ7W5', bundleId: 'fr.lasco.desktop', domains: ['app.lascoapp.com'] });
    assert.match(plist, /<string>webcredentials:app\.lascoapp\.com<\/string>/);
    assert.match(plist, /<string>48UZ7QZ7W5\.fr\.lasco\.desktop<\/string>/);
    assert.match(plist, /com\.apple\.security\.cs\.allow-jit/);
    assert.equal((plist.match(/<\/dict>/g) || []).length, 1);
  });

  it('refuse une équipe invalide et filtre les domaines', () => {
    assert.throws(() => buildPasskeyEntitlements(base, { teamId: 'x', bundleId: 'fr.lasco.desktop', domains: [] }));
    assert.deepEqual(parseDomains('https://evil.com, app.lascoapp.com app.lascoapp.com'), ['app.lascoapp.com']);
    assert.deepEqual(parseDomains(''), ['app.lascoapp.com']);
    assert.deepEqual(parseDomains('app.lascoapp.com?mode=developer'), ['app.lascoapp.com?mode=developer']);
  });

  it("n'embarque rien sans profil", () => {
    assert.equal(require('./prepare-passkeys-signing').main({}), '');
  });

  it("les entitlements hérités (processus fils) n'ont jamais Associated Domains", () => {
    const pkg = require('../package.json');
    assert.equal(pkg.build.mac.entitlementsInherit, 'build/entitlements.mac.plist');
    assert.doesNotMatch(base, /associated-domains/);
  });
});
