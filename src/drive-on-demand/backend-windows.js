'use strict';

/**
 * Windows : racine de synchronisation Cloud Files (native/windows/cloud-files), celle de OneDrive.
 * Desktop pose les fichiers fantômes (vrai nom, vraie taille), les tient à jour à chaque relevé
 * (`reconcile`) et fournit le contenu quand l'Explorateur le demande (FETCH_DATA). « Toujours
 * garder sur cet appareil » et « Libérer de l'espace » sont gérés par Windows.
 *
 * L'état réellement posé sur le disque est gardé dans `stateFile` : un relevé reprend là où le
 * précédent s'est arrêté, un échec est réessayé au relevé suivant.
 */
const path = require('path');
const { reconcile, flattenTree, treeFromList } = require('./tree');

const MAX_CACHE_BYTES = 1024 * 1024 * 1024;
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS) */
const HR_ALREADY_EXISTS = -2147024713;

const identityOf = (e) => (e.isDir ? e.id : `${e.id}|${e.fileId}`);

function createWindowsBackend({ addon, domainId, rootPath, displayName, cache, stateFile, fsImpl, log }) {
  const fsp = fsImpl.promises;
  const abs = (segs) => path.join(rootPath, ...segs);
  let connected = false;

  async function loadLive() {
    try {
      const raw = JSON.parse(await fsp.readFile(stateFile, 'utf8'));
      if (raw && raw.rootPath === rootPath) return treeFromList(raw.entries);
    } catch (_) {
      // premier passage
    }
    return treeFromList([]);
  }

  async function saveLive(live) {
    await fsp.mkdir(path.dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ rootPath, entries: flattenTree(live).map(({ path: _p, ...e }) => e) }));
    await fsp.rename(tmp, stateFile);
  }

  function onFetch(requestId, identity) {
    const fileId = String(identity || '').split('|')[1];
    if (!SAFE_ID.test(fileId || '')) {
      addon.fail(requestId);
      return;
    }
    cache
      .ensure(fileId)
      .then((p) => {
        addon.transfer(requestId, p);
        // Le contenu est désormais dans le fichier lui-même : le cache n'est qu'un passage.
        void cache.evict(MAX_CACHE_BYTES, new Set([fileId])).catch(() => undefined);
      })
      .catch((err) => {
        log('fetch', err && (err.code || err.message));
        addon.fail(requestId);
      });
  }

  async function start({ owned }) {
    try {
      await fsp.mkdir(rootPath, { recursive: true });
      if (!owned && (await fsp.readdir(rootPath)).length > 0) return { ok: false, error: 'folder-not-empty' };
    } catch (err) {
      log('mkdir', err && err.message);
      return { ok: false, error: 'permission-denied' };
    }
    try {
      addon.register({ rootPath, id: domainId, displayName: `Lasco - ${displayName}`, version: '1' });
      addon.connect(rootPath, onFetch);
      connected = true;
      return { ok: true };
    } catch (err) {
      log('register', err && err.message);
      return { ok: false, error: 'register-failed' };
    }
  }

  /** Retire l'attribut lecture seule (Windows ; dossiers gardés traversables ailleurs). */
  const writable = (p, isDir = false) => fsp.chmod(p, isDir ? 0o777 : 0o666).catch(() => undefined);

  const ops = {
    async create(parentSegs, e) {
      const item = { name: e.name, identity: identityOf(e), isDir: e.isDir, size: e.isDir ? 0 : e.size || 0, mtime: e.mtime || 0 };
      let code;
      try {
        [code] = addon.createPlaceholders(abs(parentSegs), [item]);
      } catch (err) {
        log('create', err && err.message);
        return false;
      }
      if (code === 0) return true;
      if (code !== HR_ALREADY_EXISTS) {
        log('create', code);
        return false;
      }
      // Déjà là (état perdu) : un dossier sert tel quel, un fichier reprend la bonne version.
      if (e.isDir) return true;
      return ops.update([...parentSegs, e.name], e);
    },
    async rename(fromSegs, toSegs) {
      try {
        await fsp.rename(abs(fromSegs), abs(toSegs));
        return true;
      } catch (err) {
        log('rename', err && err.code);
        return false;
      }
    },
    async update(segs, e) {
      try {
        addon.updatePlaceholder(abs(segs), { identity: identityOf(e), size: e.size || 0, mtime: e.mtime || 0 });
        return true;
      } catch (err) {
        log('update', err && err.message);
        return false;
      }
    },
    async remove(segs, e) {
      const p = abs(segs);
      await writable(p, e.isDir);
      try {
        if (e.isDir) await fsp.rmdir(p);
        else await fsp.unlink(p);
        return true;
      } catch (err) {
        if (err && err.code === 'ENOENT') return true;
        log('remove', err && err.code);
        return false;
      }
    },
  };

  async function apply(next) {
    const live = await reconcile(await loadLive(), next, ops);
    await saveLive(live);
  }

  /** Retrait : fichiers gardés rendus ordinaires, fantômes supprimés, dossiers vides retirés. */
  async function dismantle(dir) {
    let entries = [];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await dismantle(p);
        await writable(p, true);
        await fsp.rmdir(p).catch(() => undefined);
        continue;
      }
      let hydrated = false;
      try {
        hydrated = addon.isHydrated(p);
      } catch (_) {
        hydrated = false;
      }
      if (hydrated) {
        try {
          addon.revert(p);
        } catch (err) {
          log('revert', err && err.message);
        }
        await writable(p);
      } else {
        await writable(p);
        await fsp.unlink(p).catch(() => undefined);
      }
    }
  }

  async function stop({ remove }) {
    if (connected) {
      try {
        addon.disconnect();
      } catch (err) {
        log('disconnect', err && err.message);
      }
      connected = false;
    }
    if (!remove) return;
    await dismantle(rootPath);
    try {
      addon.unregister(rootPath);
    } catch (err) {
      log('unregister', err && err.message);
    }
    await fsp.rmdir(rootPath).catch(() => undefined);
    await fsp.unlink(stateFile).catch(() => undefined);
  }

  return { start, apply, stop };
}

module.exports = { createWindowsBackend, identityOf };
