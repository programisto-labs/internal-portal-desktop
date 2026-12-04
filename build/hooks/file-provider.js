'use strict';

/**
 * My Drive à la demande, macOS (docs/drive-on-demand.md, « Signature »).
 *
 * - `embedFileProvider` (afterPack) : place l'extension et le module natif compilés par
 *   `scripts/build-file-provider.mjs` dans Lasco.app, et signe l'extension en ad hoc (build non signé).
 * - `signMac` (mac.sign) : signe l'extension avec SES entitlements (sandbox, réseau, groupe d'apps)
 *   et son profil, puis laisse @electron/osx-sign signer le reste en l'ignorant. osx-sign ne connaît
 *   pas les bundles `.appex` : il signerait le binaire seul et casserait le sceau du bundle.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const NATIVE = path.join(ROOT, 'build', 'native', 'darwin');
const APPEX = 'LascoFileProvider.appex';
const ADDON = 'lasco_file_provider.node';
// Avec profil (release) : entitlements complétés par scripts/prepare-file-provider-signing.js.
const SIGNED_ENTITLEMENTS = path.join(ROOT, 'build', 'entitlements.fileprovider.signed.plist');
const ENTITLEMENTS = fs.existsSync(SIGNED_ENTITLEMENTS) ? SIGNED_ENTITLEMENTS : path.join(ROOT, 'build', 'entitlements.fileprovider.plist');
const PROFILE = path.join(ROOT, 'build', 'fileprovider.provisionprofile');
const APPEX_PATTERN = /Contents\/PlugIns\/LascoFileProvider\.appex(\/|$)/;

function codesignAppex(appexPath, { identity = '-', keychain } = {}) {
  if (fs.existsSync(PROFILE)) fs.copyFileSync(PROFILE, path.join(appexPath, 'Contents', 'embedded.provisionprofile'));
  const args = ['--force', '--options', 'runtime', '--entitlements', ENTITLEMENTS, '--sign', identity];
  if (identity !== '-') args.push('--timestamp');
  if (keychain) args.push('--keychain', keychain);
  execFileSync('codesign', [...args, appexPath], { stdio: 'inherit' });
}

/** afterPack (macOS) : Lasco.app reçoit l'extension (Contents/PlugIns) et le module (Contents/Resources/native). */
function embedFileProvider(appPath) {
  const appex = path.join(NATIVE, APPEX);
  const addon = path.join(NATIVE, ADDON);
  if (!fs.existsSync(appex) || !fs.existsSync(addon)) {
    console.log('[file-provider] non compilé (npm run build:file-provider) : mode Intelligente indisponible dans ce build');
    return false;
  }
  const plugins = path.join(appPath, 'Contents', 'PlugIns');
  fs.mkdirSync(plugins, { recursive: true });
  fs.rmSync(path.join(plugins, APPEX), { recursive: true, force: true });
  fs.cpSync(appex, path.join(plugins, APPEX), { recursive: true });
  const nativeDir = path.join(appPath, 'Contents', 'Resources', 'native');
  fs.mkdirSync(nativeDir, { recursive: true });
  fs.copyFileSync(addon, path.join(nativeDir, ADDON));
  codesignAppex(path.join(plugins, APPEX));
  console.log('[file-provider] extension et module natif embarqués');
  return true;
}

/** mac.sign d'electron-builder : extension d'abord, puis le reste par osx-sign. */
async function signMac(opts) {
  const appex = path.join(opts.app, 'Contents', 'PlugIns', APPEX);
  if (fs.existsSync(appex)) codesignAppex(appex, { identity: opts.identity || '-', keychain: opts.keychain });
  const previous = opts.ignore;
  const ignore = (file) => {
    if (APPEX_PATTERN.test(file)) return true;
    if (typeof previous === 'function') return previous(file);
    if (Array.isArray(previous)) return previous.some((p) => (p instanceof RegExp ? p.test(file) : file.includes(p)));
    if (previous instanceof RegExp) return previous.test(file);
    if (typeof previous === 'string') return file.includes(previous);
    return false;
  };
  // Même signature que sans hook (osx-sign de electron-builder, avec ses nouvelles tentatives).
  const { sign } = require('app-builder-lib/out/codeSign/macCodeSign');
  return sign({ ...opts, ignore });
}

module.exports = signMac;
module.exports.default = signMac;
module.exports.signMac = signMac;
module.exports.embedFileProvider = embedFileProvider;
module.exports.APPEX_PATTERN = APPEX_PATTERN;
