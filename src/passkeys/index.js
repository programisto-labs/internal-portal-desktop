'use strict';

/**
 * Passkeys natives de macOS (docs/passkeys.md, Electron 45 `app.configureWebAuthn`).
 *
 * `platformPasskeys` fait passer `navigator.credentials.create()` / `.get()` par la feuille de
 * passkeys d'Apple (trousseau iCloud, 1Password…). Apple ne la sert qu'aux domaines associés à
 * l'app (`webcredentials:` dans l'entitlement Associated Domains, et un fichier
 * apple-app-site-association sur le domaine) : c'est donc la connexion à Lasco, pas aux sites tiers.
 *
 * L'entitlement Associated Domains n'est valable qu'avec un profil de provisionnement embarqué
 * (`Contents/embedded.provisionprofile`). Sans lui, l'app reste comme avant : rien n'est configuré.
 */

const fs = require('fs');
const path = require('path');

/** `.../Lasco.app/Contents/MacOS/Lasco` → `.../Lasco.app`. */
function appBundlePath(exePath) {
  const macos = path.dirname(String(exePath || ''));
  const contents = path.dirname(macos);
  if (path.basename(macos) !== 'MacOS' || path.basename(contents) !== 'Contents') return null;
  return path.dirname(contents);
}

/** Vrai seulement pour l'app macOS empaquetée et signée avec le profil qui porte Associated Domains. */
function shouldEnablePlatformPasskeys({ platform, isPackaged, exePath, exists = fs.existsSync, env = process.env }) {
  if (platform !== 'darwin' || !isPackaged) return false;
  if (env && env.LASCO_DISABLE_PASSKEYS === '1') return false;
  const bundle = appBundlePath(exePath);
  if (!bundle) return false;
  try {
    return Boolean(exists(path.join(bundle, 'Contents', 'embedded.provisionprofile')));
  } catch (_) {
    return false;
  }
}

/**
 * À appeler après `app.whenReady()`. Ne lève jamais : une passkey indisponible laisse la page
 * proposer ses autres moyens de connexion. Renvoie `true` si les passkeys natives sont actives.
 */
function configurePlatformPasskeys(app, { platform = process.platform, exePath = process.execPath, exists, env, log = console } = {}) {
  if (!app || typeof app.configureWebAuthn !== 'function') return false;
  if (!shouldEnablePlatformPasskeys({ platform, isPackaged: Boolean(app.isPackaged), exePath, exists, env })) return false;
  try {
    app.configureWebAuthn({ platformPasskeys: true });
    return true;
  } catch (error) {
    log.warn('[passkeys] configureWebAuthn failed:', error && error.message ? error.message : error);
    return false;
  }
}

module.exports = { appBundlePath, shouldEnablePlatformPasskeys, configurePlatformPasskeys };
