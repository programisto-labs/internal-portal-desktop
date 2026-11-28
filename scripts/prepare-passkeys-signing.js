#!/usr/bin/env node
'use strict';

/**
 * Release macOS (docs/passkeys.md) : prépare la signature avec Associated Domains quand le profil
 * de provisionnement est fourni (secret MAC_PROVISIONING_PROFILE, en base64).
 *
 * - écrit `build/embedded.provisionprofile` et `build/entitlements.mac.passkeys.plist`
 *   (entitlements de base + Associated Domains + identifiant d'application) ;
 * - affiche les options electron-builder à ajouter (vide sans profil : build inchangé).
 *
 * Usage : node scripts/prepare-passkeys-signing.js  → stdout = arguments electron-builder.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASE_ENTITLEMENTS = path.join(ROOT, 'build', 'entitlements.mac.plist');
const PASSKEY_ENTITLEMENTS = path.join(ROOT, 'build', 'entitlements.mac.passkeys.plist');
const PROFILE = path.join(ROOT, 'build', 'embedded.provisionprofile');
const DEFAULT_DOMAINS = ['app.lascoapp.com'];

function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Domaines `webcredentials:` (hôtes seuls, sans schéma ni chemin). */
function parseDomains(raw) {
  const list = String(raw || '')
    .split(/[\s,]+/)
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  const valid = list.filter((d) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?:\?mode=developer)?$/.test(d));
  return valid.length ? [...new Set(valid)] : DEFAULT_DOMAINS;
}

/** Ajoute Associated Domains et l'identifiant d'application aux entitlements de base. */
function buildPasskeyEntitlements(basePlist, { teamId, bundleId, domains }) {
  if (!/^[A-Z0-9]{10}$/.test(String(teamId || ''))) throw new Error('APPLE_TEAM_ID invalide');
  if (!/^[A-Za-z0-9.-]+$/.test(String(bundleId || ''))) throw new Error('appId invalide');
  const extra = [
    '    <key>com.apple.application-identifier</key>',
    `    <string>${escapeXml(`${teamId}.${bundleId}`)}</string>`,
    '    <key>com.apple.developer.team-identifier</key>',
    `    <string>${escapeXml(teamId)}</string>`,
    '    <key>com.apple.developer.associated-domains</key>',
    '    <array>',
    ...domains.map((d) => `      <string>webcredentials:${escapeXml(d)}</string>`),
    '    </array>',
  ].join('\n');
  const closing = basePlist.lastIndexOf('</dict>');
  if (closing < 0) throw new Error('entitlements de base illisibles');
  return `${basePlist.slice(0, closing)}${extra}\n  ${basePlist.slice(closing)}`;
}

function main(env = process.env) {
  const profile = String(env.MAC_PROVISIONING_PROFILE || '').trim();
  if (!profile) return '';
  const bundleId = require(path.join(ROOT, 'package.json')).build.appId;
  const domains = parseDomains(env.LASCO_PASSKEY_DOMAINS);
  const plist = buildPasskeyEntitlements(fs.readFileSync(BASE_ENTITLEMENTS, 'utf8'), {
    teamId: env.APPLE_TEAM_ID,
    bundleId,
    domains,
  });
  fs.writeFileSync(PROFILE, Buffer.from(profile, 'base64'));
  fs.writeFileSync(PASSKEY_ENTITLEMENTS, plist);
  return [
    '-c.mac.provisioningProfile=build/embedded.provisionprofile',
    '-c.mac.entitlements=build/entitlements.mac.passkeys.plist',
  ].join(' ');
}

if (require.main === module) {
  try {
    process.stdout.write(main());
  } catch (error) {
    process.stderr.write(`[passkeys] ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { parseDomains, buildPasskeyEntitlements, main };
