'use strict';
/** Textes de la modale « À propos de Lasco » (logique pure, testée par scripts/test-about.js). */

const PLATFORM_NAMES = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

function formatBuildDate(builtAt) {
  const date = builtAt instanceof Date ? builtAt : new Date(builtAt);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * @param {{ name?: string, version: string, builtAt?: Date|string|number, arch?: string,
 *   platform?: string, osVersion?: string, versions?: Record<string, string> }} input
 */
function buildAboutInfo(input) {
  const name = input.name || 'Lasco';
  const built = input.builtAt != null ? formatBuildDate(input.builtAt) : '';
  const year = input.builtAt != null && built ? new Date(input.builtAt).getFullYear() : new Date().getFullYear();
  const versions = input.versions || {};
  const osName = PLATFORM_NAMES[input.platform] || input.platform || '';
  const lines = [
    `${name} ${input.version}${input.arch ? ` (${input.arch})` : ''}`,
    [
      versions.electron && `Electron ${versions.electron}`,
      versions.chrome && `Chromium ${versions.chrome}`,
      versions.node && `Node ${versions.node}`,
    ]
      .filter(Boolean)
      .join(' · '),
    [osName, input.osVersion].filter(Boolean).join(' '),
    built && `Compilée le ${built}`,
  ].filter(Boolean);
  return {
    name,
    version: input.version,
    builtLabel: built ? `Compilée le ${built}` : '',
    copyright: `Copyright © ${year} Lasco / Programisto`,
    versionText: lines.join('\n'),
  };
}

module.exports = { buildAboutInfo, formatBuildDate };
