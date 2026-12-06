'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createVaultKeys } = require('../src/vault-keys');

// safeStorage factice : « chiffre » en inversant les octets (assez pour vérifier qu'on ne garde rien en clair).
function fakeSafeStorage({ available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (text) => Buffer.from(Buffer.from(text, 'utf8').reverse()),
    decryptString: (buf) => Buffer.from(buf).reverse().toString('utf8'),
  };
}

function setup({ verified = true, available = true, platform = 'darwin' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-vault-keys-'));
  const verifications = [];
  const keys = createVaultKeys({
    safeStorage: fakeSafeStorage({ available }),
    verifyUser: async (payload) => {
      verifications.push(payload);
      return verified ? { ok: true } : { ok: false, error: 'cancelled' };
    },
    storePath: path.join(dir, 'vault-keys.json'),
    platform,
  });
  return { keys, verifications, dir };
}

const DATA = Buffer.from('k'.repeat(32)).toString('base64url');

describe('vaultKeys (safeStorage fallback)', () => {
  it('reports what it is, honestly', () => {
    assert.deepEqual(setup().keys.available(), { ok: true, kind: 'os-keystore', hardware: false, backend: 'keychain' });
    assert.deepEqual(setup({ available: false }).keys.available(), { ok: true, kind: null, hardware: false });
    assert.equal(setup({ platform: 'linux' }).keys.available().backend, 'gnome_libsecret');
  });

  it('seals without keeping the key in clear, and unseals only after the OS check', async () => {
    const { keys, verifications, dir } = setup();
    const sealed = keys.seal({ keyId: 'ws1:user1', data: DATA });
    assert.equal(sealed.ok, true);
    assert.ok(!sealed.sealed.includes(DATA));
    assert.ok(!fs.readFileSync(path.join(dir, 'vault-keys.json'), 'utf8').includes(DATA));
    const opened = await keys.unseal({ keyId: 'ws1:user1', sealed: sealed.sealed, reason: 'déverrouiller\nle Coffre' });
    assert.deepEqual(opened, { ok: true, data: DATA });
    assert.deepEqual(verifications, [{ reason: 'déverrouiller le Coffre' }]);
  });

  it('refuses when the person declines, for another keyId, an older copy, or after forget', async () => {
    const declined = setup({ verified: false });
    const s1 = declined.keys.seal({ keyId: 'a', data: DATA });
    assert.deepEqual(await declined.keys.unseal({ keyId: 'a', sealed: s1.sealed }), { ok: false, error: 'cancelled' });

    const { keys } = setup();
    const a = keys.seal({ keyId: 'a', data: DATA });
    keys.seal({ keyId: 'b', data: DATA });
    assert.deepEqual(await keys.unseal({ keyId: 'b', sealed: a.sealed }), { ok: false, error: 'invalid' });
    const a2 = keys.seal({ keyId: 'a', data: DATA });
    assert.deepEqual(await keys.unseal({ keyId: 'a', sealed: a.sealed }), { ok: false, error: 'invalid' });
    assert.equal((await keys.unseal({ keyId: 'a', sealed: a2.sealed })).ok, true);
    assert.deepEqual(keys.forget({ keyId: 'a' }), { ok: true });
    assert.deepEqual(await keys.unseal({ keyId: 'a', sealed: a2.sealed }), { ok: false, error: 'forgotten' });
  });

  it('validates its input and refuses without an OS keystore', async () => {
    const { keys } = setup();
    assert.deepEqual(keys.seal({ keyId: 'bad id!', data: DATA }), { ok: false, error: 'invalid' });
    assert.deepEqual(keys.seal({ keyId: 'a', data: 'not+base64' }), { ok: false, error: 'invalid' });
    assert.deepEqual(keys.seal({ keyId: 'a', data: 'x'.repeat(6000) }), { ok: false, error: 'invalid' });
    assert.deepEqual(await keys.unseal({ keyId: 'a', sealed: 'garbage' }), { ok: false, error: 'invalid' });
    const none = setup({ available: false });
    assert.deepEqual(none.keys.seal({ keyId: 'a', data: DATA }), { ok: false, error: 'unavailable' });
  });
});
