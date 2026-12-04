'use strict';

/**
 * Linux : système de fichiers FUSE en lecture seule (native/linux/drive-fuse). L'arbre est servi
 * par le module natif ; ouvrir un fichier demande son contenu (hydrate), téléchargé dans le cache
 * puis lu par le noyau. Le cache est la seule copie locale : plafonné, les plus anciens partent.
 */
const { execFile } = require('child_process');
const { flattenTree } = require('./tree');

const MAX_CACHE_BYTES = 10 * 1024 * 1024 * 1024;
const ENOENT = 2;
const EIO = 5;
const EACCES = 13;

function createLinuxBackend({ addon, domainId, rootPath, cache, fileIdOf, fsImpl, execFileImpl = execFile, log }) {
  let mounted = false;

  const unmountStale = () =>
    new Promise((resolve) => {
      // Lasco arrêté brutalement : point de montage « déconnecté » à libérer avant de remonter.
      execFileImpl('fusermount3', ['-uz', rootPath], () => resolve());
    });

  function hydrate(slot, id) {
    const fileId = fileIdOf(id);
    if (!fileId) {
      addon.complete(slot, null, ENOENT);
      return;
    }
    cache
      .ensure(fileId)
      .then((p) => {
        addon.complete(slot, p, 0);
        void cache.evict(MAX_CACHE_BYTES, new Set([fileId])).catch(() => undefined);
      })
      .catch((err) => {
        log('hydrate', err && (err.code || err.message));
        addon.complete(slot, null, err && err.code === 'not-authenticated' ? EACCES : EIO);
      });
  }

  async function start() {
    await unmountStale();
    try {
      await fsImpl.promises.mkdir(rootPath, { recursive: true });
      const names = await fsImpl.promises.readdir(rootPath);
      if (names.length > 0) return { ok: false, error: 'folder-not-empty' };
    } catch (err) {
      log('mkdir', err && err.message);
      return { ok: false, error: 'permission-denied' };
    }
    try {
      addon.setTree([]);
      addon.mount(rootPath, `lasco-${domainId}`, hydrate);
      mounted = true;
      return { ok: true };
    } catch (err) {
      log('mount', err && err.message);
      return { ok: false, error: 'mount-failed' };
    }
  }

  async function apply(next) {
    addon.setTree(
      flattenTree(next).map((e) => ({ path: e.path, id: e.id, isDir: e.isDir, size: e.isDir || e.size === null ? -1 : e.size, mtime: e.mtime || 0 })),
    );
  }

  async function stop({ remove }) {
    if (mounted) {
      try {
        addon.unmount();
      } catch (err) {
        log('unmount', err && err.message);
      }
      mounted = false;
    }
    if (remove) {
      // Le point de montage vide est retiré ; jamais un dossier qui contient quelque chose.
      await fsImpl.promises.rmdir(rootPath).catch(() => undefined);
    }
  }

  async function freeSpace() {
    const before = await cache.usage();
    const { total } = await cache.evict(0);
    return { ok: true, freed: Math.max(0, before - total) };
  }

  return { start, apply, stop, freeSpace };
}

module.exports = { createLinuxBackend, MAX_CACHE_BYTES };
