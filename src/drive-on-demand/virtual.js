'use strict';

/**
 * My Drive à la demande sous Windows (Cloud Files) et Linux (FUSE) : docs/drive-on-demand.md.
 *
 * Contrairement à macOS (extension séparée), tout tourne dans le processus principal : la session
 * confiée par la page reste en mémoire, Desktop relève My Drive toutes les 60 s et télécharge un
 * fichier quand l'OS le demande (ouverture dans l'Explorateur / le gestionnaire de fichiers).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRemote, RemoteError } = require('./remote');
const { createContentCache } = require('./cache');
const { buildTree, sanitizeName, pathOf, ROOT_ID } = require('./tree');
const { domainIdFor, cleanSession } = require('./macos');
const { createLinuxBackend } = require('./backend-linux');
const { createWindowsBackend } = require('./backend-windows');

const REFRESH_MS = 60 * 1000;

function defaultFolder(homeDir, displayName) {
  const name = sanitizeName(`Lasco - ${displayName}`) || 'Lasco';
  return path.join(homeDir, name);
}

function createVirtualOnDemand({
  store,
  apiBase,
  platform = process.platform,
  addonPath,
  loadAddon = (p) => require(p),
  cacheRoot,
  stateDir,
  homeDir = os.homedir(),
  fsImpl = fs,
  fetchImpl = globalThis.fetch,
  execFileImpl,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  log = () => {},
  createBackend = null,
} = {}) {
  let addon = null;
  let addonError = null;
  let session = null;
  let active = null; // { domainId, rootPath, backend, cache }
  let timer = null;
  let chain = Promise.resolve();
  let tree = null;
  /** Dernier échec du démarrage (dossier non vide, montage refusé), montré dans les réglages. */
  let lastError = null;

  const serial = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  function loadNative() {
    if (addon || addonError) return addon;
    if (platform !== 'win32' && platform !== 'linux') {
      addonError = 'unsupported-platform';
      return null;
    }
    try {
      if (!addonPath || !fsImpl.existsSync(addonPath)) throw new Error('missing');
      addon = loadAddon(addonPath);
    } catch (err) {
      // Linux sans libfuse3 : le module ne se charge pas.
      addonError = platform === 'linux' && err && /fuse/i.test(String(err.message)) ? 'fuse-missing' : 'not-installed';
      log('load', err && err.message);
    }
    if (addon && platform === 'linux' && !fsImpl.existsSync('/dev/fuse')) {
      addon = null;
      addonError = 'fuse-missing';
    }
    return addon;
  }

  const remote = createRemote({ apiBase, getSession: () => session, fetchImpl });

  function makeBackend(domainId, rootPath, displayName) {
    const cache = createContentCache({ dir: path.join(cacheRoot, domainId), downloadUrl: remote.downloadUrl, fetchImpl });
    const ctx = {
      addon: loadNative(),
      domainId,
      rootPath,
      displayName,
      cache,
      stateFile: path.join(stateDir, `on-demand-${domainId}.json`),
      fileIdOf: (id) => {
        const e = tree && tree.get(id);
        return e && !e.isDir ? e.fileId : null;
      },
      fsImpl,
      execFileImpl,
      log,
    };
    if (createBackend) return { backend: createBackend(ctx), cache };
    return { backend: platform === 'win32' ? createWindowsBackend(ctx) : createLinuxBackend(ctx), cache };
  }

  function status() {
    const supported = Boolean(loadNative());
    const c = store.get();
    return {
      supported,
      reason: addonError,
      smart: c.smart,
      folderChoosable: true,
      folder: c.smartFolder || (c.smart && c.smart.rootPath) || null,
      error: lastError,
    };
  }

  async function refresh() {
    if (!active || !session) return false;
    let listing;
    try {
      listing = await remote.fetchListing();
    } catch (err) {
      log('listing', err instanceof RemoteError ? err.code : err && err.message);
      return false;
    }
    tree = buildTree(listing);
    try {
      await active.backend.apply(tree);
      return true;
    } catch (err) {
      log('apply', err && err.message);
      return false;
    }
  }

  function startTimer() {
    if (timer) return;
    timer = setIntervalImpl(() => void serial(refresh), REFRESH_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function stopTimer() {
    if (timer) clearIntervalImpl(timer);
    timer = null;
  }

  async function stopActive({ remove }) {
    stopTimer();
    const a = active;
    active = null;
    tree = null;
    if (!a) return;
    try {
      await a.backend.stop({ remove });
    } catch (err) {
      log('stop', err && err.message);
    }
    if (remove) await a.cache.clear().catch(() => undefined);
  }

  /** Retire l'emplacement : fichiers gardés rendus ordinaires (Windows), copies non gardées retirées. */
  function removeActive() {
    return serial(async () => {
      const smart = store.get().smart;
      if (active) await stopActive({ remove: true });
      else if (smart && loadNative()) {
        // Emplacement d'une session précédente, pas démarré : on le retire quand même.
        const { backend, cache } = makeBackend(smart.domainId, smart.rootPath, smart.displayName);
        await backend.stop({ remove: true }).catch((err) => log('stop', err && err.message));
        await cache.clear().catch(() => undefined);
      }
      store.setSmart(null);
      return { ok: true };
    });
  }

  async function start(s) {
    const c = store.get();
    const domainId = domainIdFor(s.userId, s.workspaceSlug);
    const same = c.smart && c.smart.domainId === domainId;
    const rootPath = (same && c.smart.rootPath) || c.smartFolder || defaultFolder(homeDir, s.displayName);
    const { backend, cache } = makeBackend(domainId, rootPath, s.displayName);
    const res = await backend.start({ owned: Boolean(same) });
    lastError = res.ok ? null : res.error;
    if (!res.ok) return res;
    active = { domainId, rootPath, backend, cache };
    store.setSmart({ domainId, userId: s.userId, workspaceSlug: s.workspaceSlug, displayName: s.displayName, rootPath });
    startTimer();
    return { ok: true };
  }

  /** Session envoyée par la page (null : déconnexion). Démarre l'emplacement au premier passage. */
  function setSession(raw) {
    return serial(async () => {
      const c = store.get();
      if (!c.enabled || c.mode !== 'smart') return { ok: false, error: 'disabled' };
      if (!loadNative()) return { ok: false, error: addonError || 'desktop-unavailable' };
      if (raw === null) {
        session = null;
        // Linux : démonté (plus rien n'y répond) ; Windows : fantômes et fichiers gardés restent.
        await stopActive({ remove: false });
        return { ok: true };
      }
      const s = cleanSession(raw);
      if (!s) return { ok: false, error: 'invalid-session' };
      const domainId = domainIdFor(s.userId, s.workspaceSlug);
      if (c.smart && c.smart.domainId !== domainId) {
        await stopActive({ remove: true });
        store.setSmart(null);
      }
      session = s;
      if (!active) {
        const res = await start(s);
        if (!res.ok) return res;
        void serial(refresh);
      }
      return { ok: true };
    });
  }

  function signal() {
    return serial(refresh);
  }

  function onConfigChange(config) {
    if (!config.enabled || config.mode !== 'smart') return removeActive();
    return Promise.resolve();
  }

  /**
   * Nouveau dossier choisi dans les réglages : l'emplacement actuel est retiré, le suivant démarre
   * dans ce dossier dès la session suivante (tout de suite si la page en a déjà confié une).
   */
  async function setFolder(folder) {
    const check = await checkFolder(folder);
    if (!check.ok) return check;
    await removeActive();
    lastError = null;
    store.setSmartFolder(folder);
    if (session) {
      const res = await serial(() => start(session));
      if (!res.ok) return res;
      void serial(refresh);
    }
    return { ok: true, path: folder };
  }

  async function checkFolder(folder) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) return { ok: false, error: 'invalid-folder' };
    try {
      const names = await fsImpl.promises.readdir(folder);
      if (names.length > 0) return { ok: false, error: 'folder-not-empty' };
    } catch (err) {
      if (!err || err.code !== 'ENOENT') return { ok: false, error: 'permission-denied' };
    }
    return { ok: true };
  }

  /** Linux : vide le cache des fichiers téléchargés (ils se retéléchargent à l'ouverture suivante). */
  async function freeSpace() {
    if (!active || !active.backend.freeSpace) return { ok: false };
    return active.backend.freeSpace();
  }

  /** Fermeture de Lasco : démonte (Linux) / se déconnecte (Windows), sans rien retirer. */
  function shutdown() {
    return serial(() => stopActive({ remove: false }));
  }

  /** Chemin d'un élément dans l'emplacement (`root`, `folder:<id>`, `file:<refId>`), ou null. */
  async function locate(itemId) {
    const smart = store.get().smart;
    if (!active || !smart || !smart.rootPath) return null;
    if (itemId === 'root') return smart.rootPath;
    if (!tree || !tree.has(itemId) || itemId === ROOT_ID) return null;
    const p = path.join(smart.rootPath, ...pathOf(tree, itemId));
    return fsImpl.existsSync(p) ? p : null;
  }

  return { status, setSession, signal, removeActive, onConfigChange, setFolder, checkFolder, freeSpace, shutdown, locate };
}

module.exports = { createVirtualOnDemand, defaultFolder };
