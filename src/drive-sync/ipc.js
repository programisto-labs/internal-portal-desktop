'use strict';

/**
 * Canaux IPC de la synchronisation My Drive (docs/drive-sync.md).
 *
 * - Le portail (cadre principal de la fenêtre principale, origine du portail) lit la config, lie
 *   le dossier à son compte, lit / écrit dans CE dossier seulement et remonte l'état.
 * - Les Réglages de Desktop (vue `file:`) choisissent le dossier et activent la synchro.
 * Le portail ne choisit jamais de chemin : `root` doit être le dossier des réglages, activé et lié.
 */
const path = require('path');
const { sanitizeManifest, isConfinedRelativePath } = require('./fs-ops');

const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/;

const MAX_LABEL = 200;

function registerDriveSyncIpc({
  ipcMain,
  store,
  fsOps,
  isTrustedPortalSender,
  isFromSettings,
  pickFolder,
  openFolder,
  showItemInFolder = () => {},
  openSettings,
  refreshSettings,
  notifyPortal,
  onDemand = null,
}) {
  const denied = { ok: false, error: 'desktop-unavailable' };
  const bound = () => {
    const c = store.get();
    return c.enabled && c.mode === 'full' && c.rootPath && c.ownerUserId ? c : null;
  };
  const isBoundRoot = (root) => {
    const c = bound();
    return Boolean(c && typeof root === 'string' && root === c.rootPath);
  };
  const obj = (v) => (v && typeof v === 'object' ? v : {});

  store.onChange((config) => {
    notifyPortal(config);
    if (onDemand) void onDemand.onConfigChange(config).then(() => refreshSettings());
  });

  // --- Portail ---
  ipcMain.handle('drive-sync-get-config', (event) => {
    if (!isTrustedPortalSender(event)) return null;
    return store.publicConfig();
  });
  ipcMain.handle('drive-sync-bind', (event, payload) => {
    if (!isTrustedPortalSender(event)) return denied;
    const p = obj(payload);
    const label = typeof p.label === 'string' ? p.label.slice(0, MAX_LABEL) : null;
    const res = store.bind(p.userId, label);
    refreshSettings();
    return res;
  });
  ipcMain.handle('drive-sync-report', (event, payload) => {
    if (!isTrustedPortalSender(event)) return false;
    const p = obj(payload);
    const ok = store.reportRun(p.userId, p.summary);
    if (ok) refreshSettings();
    return ok;
  });
  ipcMain.handle('drive-sync-open-settings', (event) => {
    if (!isTrustedPortalSender(event)) return false;
    openSettings();
    return true;
  });
  // Le choix du dossier se fait dans les Réglages de Desktop, jamais depuis la page.
  ipcMain.handle('drive-sync-choose-folder', (event) => {
    if (!isTrustedPortalSender(event)) return denied;
    openSettings();
    return { ok: false, cancelled: true };
  });
  ipcMain.handle('drive-sync-validate-folder', async (event, payload) => {
    if (!isTrustedPortalSender(event)) return denied;
    const root = obj(payload).path;
    const c = store.get();
    if (!c.enabled || c.mode !== 'full' || root !== c.rootPath) return { ok: false, error: 'no-folder' };
    return fsOps.validateFolder(root);
  });
  ipcMain.handle('drive-sync-read-manifest', (event, payload) => {
    if (!isTrustedPortalSender(event)) return null;
    const p = obj(payload);
    const c = bound();
    if (!c || p.root !== c.rootPath || p.userId !== c.ownerUserId) return null;
    return fsOps.readManifest(c.ownerUserId, c.rootPath);
  });
  ipcMain.handle('drive-sync-write-manifest', (event, payload) => {
    if (!isTrustedPortalSender(event)) return { ok: false };
    const c = bound();
    if (!c) return { ok: false };
    const manifest = sanitizeManifest(obj(payload).manifest, { userId: c.ownerUserId, rootPath: c.rootPath });
    return manifest ? fsOps.writeManifest(manifest) : { ok: false };
  });
  ipcMain.handle('drive-sync-stat', (event, payload) => {
    const p = obj(payload);
    // Refus : présenté comme occupé, la page ne choisira jamais ce chemin.
    if (!isTrustedPortalSender(event) || !isBoundRoot(p.root)) return { exists: true, isSymlink: true, isFile: false };
    return fsOps.stat(p.root, p.relativePath);
  });
  ipcMain.handle('drive-sync-write-file', (event, payload) => {
    if (!isTrustedPortalSender(event)) return denied;
    const p = obj(payload);
    if (!isBoundRoot(p.root)) return { ok: false, error: 'account-mismatch' };
    return fsOps.writeFile({ root: p.root, relativePath: p.relativePath, url: p.url, expectedSize: p.expectedSize });
  });
  // Miroir : liste, déplacements, corbeille, dossiers. Toujours dans le dossier lié.
  ipcMain.handle('drive-sync-list', (event, payload) => {
    const p = obj(payload);
    if (!isTrustedPortalSender(event)) return denied;
    if (!isBoundRoot(p.root)) return { ok: false, error: 'account-mismatch' };
    return fsOps.list(p.root);
  });
  ipcMain.handle('drive-sync-move', (event, payload) => {
    const p = obj(payload);
    if (!isTrustedPortalSender(event)) return denied;
    if (!isBoundRoot(p.root)) return { ok: false, error: 'account-mismatch' };
    return fsOps.move({ root: p.root, from: p.from, to: p.to });
  });
  ipcMain.handle('drive-sync-trash', (event, payload) => {
    const p = obj(payload);
    if (!isTrustedPortalSender(event)) return denied;
    if (!isBoundRoot(p.root)) return { ok: false, error: 'account-mismatch' };
    return fsOps.trash({ root: p.root, relativePath: p.relativePath });
  });
  ipcMain.handle('drive-sync-mkdir', (event, payload) => {
    const p = obj(payload);
    if (!isTrustedPortalSender(event)) return denied;
    if (!isBoundRoot(p.root)) return { ok: false, error: 'account-mismatch' };
    return fsOps.mkdir({ root: p.root, relativePath: p.relativePath });
  });
  ipcMain.handle('drive-sync-remove-empty-dir', (event, payload) => {
    const p = obj(payload);
    if (!isTrustedPortalSender(event)) return denied;
    if (!isBoundRoot(p.root)) return { ok: false, error: 'account-mismatch' };
    return fsOps.removeEmptyDir({ root: p.root, relativePath: p.relativePath });
  });

  // À la demande (docs/drive-on-demand.md) : la page confie son jeton d'accès court.
  ipcMain.handle('drive-sync-set-on-demand-session', async (event, payload) => {
    if (!isTrustedPortalSender(event) || !onDemand) return denied;
    const res = await onDemand.setSession(payload === null ? null : obj(payload));
    refreshSettings();
    return res;
  });

  /**
   * Où est cet élément de My Drive sur l'ordinateur ? `{ kind: 'root' | 'folder' | 'file', id,
   * relativePath? }` ; `relativePath` (chemin d'un dossier dans la copie complète, calculé par la
   * page comme le miroir) n'est accepté que confiné au dossier synchronisé. Jamais d'autre chemin.
   */
  async function locate(p) {
    const c = store.get();
    if (!c.enabled || !['root', 'folder', 'file'].includes(p.kind)) return null;
    if (p.kind !== 'root' && (typeof p.id !== 'string' || !ITEM_ID.test(p.id))) return null;
    if (c.mode === 'smart') {
      if (!onDemand || !onDemand.locate) return null;
      return onDemand.locate(p.kind === 'root' ? 'root' : `${p.kind}:${p.id}`);
    }
    const b = bound();
    if (!b) return null;
    if (p.kind === 'root') return b.rootPath;
    let rel = null;
    if (p.kind === 'file') {
      const manifest = await fsOps.readManifest(b.ownerUserId, b.rootPath);
      const entry = manifest && manifest.entries && manifest.entries[p.id];
      rel = entry && typeof entry.relativePath === 'string' ? entry.relativePath : null;
    } else if (typeof p.relativePath === 'string') {
      rel = p.relativePath;
    }
    if (!rel || !isConfinedRelativePath(rel)) return null;
    const st = await fsOps.stat(b.rootPath, rel);
    if (!st.exists || st.isSymlink || (p.kind === 'file') !== Boolean(st.isFile)) return null;
    return path.join(b.rootPath, ...rel.split('/'));
  }
  ipcMain.handle('drive-sync-locate', async (event, payload) => {
    if (!isTrustedPortalSender(event)) return denied;
    const found = await locate(obj(payload));
    return { ok: true, available: Boolean(found) };
  });
  ipcMain.handle('drive-sync-reveal', async (event, payload) => {
    if (!isTrustedPortalSender(event)) return denied;
    const p = obj(payload);
    const found = await locate(p);
    if (!found) return { ok: false, error: 'not-synced' };
    // Un fichier est montré sélectionné dans son dossier ; un dossier s'ouvre.
    if (p.kind === 'file') showItemInFolder(found);
    else openFolder(found);
    return { ok: true };
  });

  // --- Réglages de Desktop ---
  ipcMain.handle('settings-modal-drive-set-mode', (event, mode) => {
    if (!isFromSettings(event) || (mode !== 'full' && mode !== 'smart')) return denied;
    if (mode === 'smart' && !(onDemand && onDemand.status().supported)) return { ok: false, error: 'smart-unavailable' };
    store.setMode(mode);
    refreshSettings();
    return { ok: true };
  });
  ipcMain.handle('settings-modal-drive-open-smart', (event) => {
    if (!isFromSettings(event) || !onDemand) return false;
    const smart = onDemand.status().smart;
    if (!smart || !smart.rootPath) return false;
    openFolder(smart.rootPath);
    return true;
  });

  ipcMain.handle('settings-modal-drive-choose-smart-folder', async (event) => {
    if (!isFromSettings(event) || !onDemand || !onDemand.setFolder) return denied;
    const picked = await pickFolder(onDemand.status().folder);
    if (!picked) return { ok: false, cancelled: true };
    const res = await onDemand.setFolder(picked);
    refreshSettings();
    return res;
  });
  ipcMain.handle('settings-modal-drive-free-space', async (event) => {
    if (!isFromSettings(event) || !onDemand || !onDemand.freeSpace) return denied;
    return onDemand.freeSpace();
  });

  async function chooseFolder() {
    const picked = await pickFolder(store.get().rootPath);
    if (!picked) return { ok: false, cancelled: true };
    const check = await fsOps.validateFolder(picked);
    if (!check.ok) return check;
    store.setFolder(picked);
    return { ok: true, path: picked };
  }
  ipcMain.handle('settings-modal-drive-choose-folder', async (event) => {
    if (!isFromSettings(event)) return denied;
    return chooseFolder();
  });
  ipcMain.handle('settings-modal-drive-set-enabled', async (event, enabled) => {
    if (!isFromSettings(event) || typeof enabled !== 'boolean') return denied;
    if (!enabled) {
      store.setEnabled(false);
      return { ok: true };
    }
    // Intelligente indisponible ici (build de dev, macOS < 13, Linux sans FUSE) : synchro complète.
    if (store.get().mode === 'smart' && !(onDemand && onDemand.status().supported)) store.setMode('full');
    if (store.get().mode === 'smart') {
      store.setEnabled(true);
      return { ok: true };
    }
    if (!store.get().rootPath) {
      // Activer sans dossier : on le demande tout de suite.
      const res = await chooseFolder();
      if (!res.ok) return res;
    } else {
      const check = await fsOps.validateFolder(store.get().rootPath);
      if (!check.ok) return check;
    }
    store.setEnabled(true);
    return { ok: true };
  });
  ipcMain.handle('settings-modal-drive-open-folder', (event) => {
    if (!isFromSettings(event)) return false;
    const { rootPath } = store.get();
    if (!rootPath) return false;
    openFolder(rootPath);
    return true;
  });
}

/** Ce que voient les Réglages (jamais le portail). */
function driveSyncSettingsState(store, onDemand = null) {
  const c = store.get();
  const od = onDemand ? onDemand.status() : { supported: false, reason: 'unsupported-platform', smart: null };
  return {
    enabled: c.enabled,
    mode: c.mode,
    rootPath: c.rootPath,
    ownerLabel: c.ownerLabel,
    bound: Boolean(c.ownerUserId),
    lastRun: c.lastRun,
    rejected: store.rejectedAccount(),
    smartSupported: od.supported,
    smartReason: od.reason,
    smart: od.smart ? { displayName: od.smart.displayName, rootPath: od.smart.rootPath } : null,
    // Windows / Linux : dossier de l'emplacement à la demande au choix ; Linux : cache à vider.
    smartFolderChoosable: Boolean(od.folderChoosable),
    smartFolder: od.folder || null,
    smartError: od.error || null,
    smartFreeable: Boolean(onDemand && onDemand.freeSpace) && process.platform === 'linux',
    platform: process.platform,
  };
}

module.exports = { registerDriveSyncIpc, driveSyncSettingsState };
