#!/usr/bin/env node
'use strict';

/**
 * Release macOS (docs/drive-on-demand.md, « Signature ») : prépare l'extension File Provider quand
 * son profil de provisionnement est fourni (secret MAC_FILEPROVIDER_PROFILE, en base64).
 *
 * - écrit `build/fileprovider.provisionprofile` (embarqué dans l'extension par build/hooks/file-provider.js) ;
 * - écrit `build/entitlements.fileprovider.signed.plist` (entitlements de l'extension + identifiant
 *   d'application et équipe, exigés avec un profil) ;
 * - compile l'extension (scripts/build-file-provider.mjs).
 * Sans profil : rien (l'extension n'est pas embarquée, Intelligente reste grisée sur macOS).
 *
 * Usage : node scripts/prepare-file-provider-signing.js → stdout « enabled » ou « skipped ».
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASE = path.join(ROOT, 'build', 'entitlements.fileprovider.plist');
const SIGNED = path.join(ROOT, 'build', 'entitlements.fileprovider.signed.plist');
const PROFILE = path.join(ROOT, 'build', 'fileprovider.provisionprofile');
const EXTENSION_ID = 'fr.lasco.desktop.fileprovider';

function withIdentity(basePlist, teamId) {
  if (!/^[A-Z0-9]{10}$/.test(String(teamId || ''))) throw new Error('APPLE_TEAM_ID invalide');
  const extra = [
    '    <key>com.apple.application-identifier</key>',
    `    <string>${teamId}.${EXTENSION_ID}</string>`,
    '    <key>com.apple.developer.team-identifier</key>',
    `    <string>${teamId}</string>`,
  ].join('\n');
  const closing = basePlist.lastIndexOf('</dict>');
  if (closing < 0) throw new Error('entitlements de l’extension illisibles');
  return `${basePlist.slice(0, closing)}${extra}\n  ${basePlist.slice(closing)}`;
}

function main(env = process.env, { build = true } = {}) {
  const profile = String(env.MAC_FILEPROVIDER_PROFILE || '').trim();
  if (!profile) return 'skipped';
  fs.writeFileSync(PROFILE, Buffer.from(profile, 'base64'));
  fs.writeFileSync(SIGNED, withIdentity(fs.readFileSync(BASE, 'utf8'), env.APPLE_TEAM_ID));
  if (build) execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-file-provider.mjs')], { stdio: ['ignore', 2, 'inherit'] }); // stdout : l'état seul (lu par $GITHUB_ENV)
  return 'enabled';
}

if (require.main === module) {
  try {
    process.stdout.write(main());
  } catch (error) {
    process.stderr.write(`[file-provider] ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { main, withIdentity, EXTENSION_ID };
