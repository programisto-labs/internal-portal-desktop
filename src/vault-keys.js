'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/**
 * Clé de l'appareil pour le Coffre chiffré de bout en bout (`lascoDesktop.vaultKeys`, ADR-006 du portail,
 * docs/passkeys-provider.md, « Clé du Coffre protégée par l'OS »).
 *
 * Le portail garde la clé de son Coffre (`K_v`) chiffrée sur l'appareil. Sans ce pont, elle l'est par une clé
 * WebCrypto non exportable dans IndexedDB : tout script du portail peut s'en servir sans rien demander. Avec lui,
 * `K_v` est scellée par le trousseau de l'OS et ne se descelle qu'après une vérification d'identité (Touch ID, mot
 * de passe de session, Windows Hello) :
 *
 * - `seal({ keyId, data })` → `{ ok, sealed }` : `data` (base64url, 4 Ko au plus) chiffrée par `safeStorage`
 *   d'Electron (clé « Lasco Safe Storage » du trousseau macOS, DPAPI sous Windows, libsecret sous Linux), avec
 *   `keyId` et un lien aléatoire gardé dans `vault-keys.json` ;
 * - `unseal({ keyId, sealed, reason })` → `{ ok, data }` : vérification d'identité d'abord (`reason` affiché par le
 *   système), puis déchiffrement ; refusé si le lien a été oublié ou ne correspond pas ;
 * - `forget({ keyId })` : oublie le lien, les copies scellées ne se descellent plus.
 *
 * Ce n'est pas une clé matérielle (Secure Enclave, TPM) : `kind: 'os-keystore'`, `hardware: false`. Une clé de la
 * Secure Enclave demande un utilitaire natif signé avec un groupe de trousseau (entitlement
 * `keychain-access-groups`) ; le contrat ne change pas le jour où il existe (`kind: 'secure-enclave'`).
 */

const KEY_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const MAX_DATA = 5462; // 4 Kio en base64url
const PREFIX = 'lvk1.';
const MAX_REASON = 160;

function backendName(platform, safeStorage) {
  if (platform === 'darwin') return 'keychain';
  if (platform === 'win32') return 'dpapi';
  try {
    const backend = typeof safeStorage.getSelectedStorageBackend === 'function' ? safeStorage.getSelectedStorageBackend() : 'unknown';
    return backend === 'basic_text' ? null : backend;
  } catch (_) {
    return null;
  }
}

function createVaultKeys({ safeStorage, verifyUser, storePath, platform = process.platform, fileSystem = fs }) {
  function readBindings() {
    try {
      const parsed = JSON.parse(fileSystem.readFileSync(storePath, 'utf8'));
      return parsed && typeof parsed.bindings === 'object' && parsed.bindings ? parsed.bindings : {};
    } catch (_) {
      return {};
    }
  }

  function writeBindings(bindings) {
    fileSystem.mkdirSync(path.dirname(storePath), { recursive: true });
    const tmp = `${storePath}.${process.pid}.tmp`;
    fileSystem.writeFileSync(tmp, JSON.stringify({ version: 1, bindings }), { mode: 0o600 });
    fileSystem.renameSync(tmp, storePath);
  }

  function info() {
    let encryption = false;
    try {
      encryption = Boolean(safeStorage && safeStorage.isEncryptionAvailable());
    } catch (_) {
      encryption = false;
    }
    const backend = encryption ? backendName(platform, safeStorage) : null;
    return backend ? { kind: 'os-keystore', hardware: false, backend } : { kind: null, hardware: false };
  }

  return {
    available() {
      return { ok: true, ...info() };
    },

    seal({ keyId, data } = {}) {
      if (!info().kind) return { ok: false, error: 'unavailable' };
      if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) return { ok: false, error: 'invalid' };
      if (typeof data !== 'string' || !data || data.length > MAX_DATA || !B64URL.test(data)) return { ok: false, error: 'invalid' };
      const binding = crypto.randomBytes(16).toString('hex');
      const bindings = readBindings();
      bindings[keyId] = binding;
      writeBindings(bindings);
      const sealed = safeStorage.encryptString(JSON.stringify({ v: 1, keyId, binding, data }));
      return { ok: true, sealed: PREFIX + Buffer.from(sealed).toString('base64url') };
    },

    async unseal({ keyId, sealed, reason } = {}) {
      if (!info().kind) return { ok: false, error: 'unavailable' };
      if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) return { ok: false, error: 'invalid' };
      if (typeof sealed !== 'string' || !sealed.startsWith(PREFIX) || sealed.length > 16384) return { ok: false, error: 'invalid' };
      const binding = readBindings()[keyId];
      if (!binding) return { ok: false, error: 'forgotten' };
      const text = typeof reason === 'string' ? reason.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_REASON) : '';
      const verified = await verifyUser({ reason: text || 'déverrouiller le Coffre' });
      if (!verified || verified.ok !== true) return { ok: false, error: (verified && verified.error) || 'denied' };
      let payload;
      try {
        payload = JSON.parse(safeStorage.decryptString(Buffer.from(sealed.slice(PREFIX.length), 'base64url')));
      } catch (_) {
        return { ok: false, error: 'invalid' };
      }
      if (!payload || payload.v !== 1 || payload.keyId !== keyId || payload.binding !== binding || typeof payload.data !== 'string') {
        return { ok: false, error: 'invalid' };
      }
      return { ok: true, data: payload.data };
    },

    forget({ keyId } = {}) {
      if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) return { ok: false, error: 'invalid' };
      const bindings = readBindings();
      if (bindings[keyId]) {
        delete bindings[keyId];
        writeBindings(bindings);
      }
      return { ok: true };
    },
  };
}

module.exports = { createVaultKeys };
