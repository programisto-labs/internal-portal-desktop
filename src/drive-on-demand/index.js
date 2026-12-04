'use strict';

/**
 * My Drive à la demande (docs/drive-on-demand.md) : fichiers listés par l'OS, téléchargés à
 * l'ouverture. macOS : File Provider (extension). Windows : Cloud Files. Linux : FUSE.
 * Même contrat pour les trois : status, setSession, signal, removeActive, onConfigChange.
 */
const { createMacOnDemand, domainIdFor, cleanSession, macosSupported, APP_GROUP } = require('./macos');
const { createVirtualOnDemand, defaultFolder } = require('./virtual');

function createDriveOnDemand(options = {}) {
  const platform = options.platform || process.platform;
  if (platform === 'win32' || platform === 'linux') return createVirtualOnDemand({ ...options, platform });
  const mac = createMacOnDemand({ ...options, platform });
  // Le Finder impose l'emplacement : pas de dossier au choix.
  return { ...mac, status: () => ({ ...mac.status(), folderChoosable: false, folder: null }) };
}

module.exports = { createDriveOnDemand, domainIdFor, cleanSession, macosSupported, APP_GROUP, defaultFolder };
