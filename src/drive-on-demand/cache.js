'use strict';

/**
 * Cache des contenus téléchargés (Linux : fichiers servis par FUSE ; Windows : fichier temporaire
 * avant transfert). Un fichier par version (`fileId`), écrit en `.part` puis renommé : jamais de
 * contenu partiel servi. Téléchargements uniques par version (plusieurs ouvertures, un seul réseau).
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const MAX_FILE_BYTES = 5 * 1024 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function createContentCache({ dir, downloadUrl, fetchImpl = globalThis.fetch, fsp = fs.promises, allowHttp = false }) {
  const inFlight = new Map();

  function pathFor(fileId) {
    if (!SAFE_ID.test(String(fileId))) throw new Error('invalid-file-id');
    return path.join(dir, fileId);
  }

  async function exists(p) {
    try {
      return (await fsp.stat(p)).isFile();
    } catch (_) {
      return false;
    }
  }

  async function download(fileId, target) {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const url = new URL(await downloadUrl(fileId));
    if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) throw new Error('network');
    const part = `${target}.${crypto.randomBytes(4).toString('hex')}.part`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetchImpl(url.toString(), { signal: controller.signal });
      if (!res.ok || !res.body) throw new Error('network');
      let size = 0;
      const counter = async function* (source) {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > MAX_FILE_BYTES) throw new Error('too-large');
          yield chunk;
        }
      };
      const out = await fsp.open(part, 'wx', 0o600);
      try {
        await pipeline(Readable.fromWeb(res.body), counter, out.createWriteStream());
      } finally {
        await out.close().catch(() => undefined);
      }
      await fsp.rename(part, target);
      return target;
    } finally {
      clearTimeout(timer);
      await fsp.unlink(part).catch(() => undefined);
    }
  }

  /** Chemin du contenu de `fileId`, téléchargé au besoin. */
  async function ensure(fileId) {
    const target = pathFor(fileId);
    if (await exists(target)) {
      const now = new Date();
      await fsp.utimes(target, now, now).catch(() => undefined); // récent pour l'éviction
      return target;
    }
    if (!inFlight.has(fileId)) {
      inFlight.set(fileId, download(fileId, target).finally(() => inFlight.delete(fileId)));
    }
    return inFlight.get(fileId);
  }

  async function list() {
    let names = [];
    try {
      names = await fsp.readdir(dir);
    } catch (_) {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (!SAFE_ID.test(name)) continue;
      try {
        const st = await fsp.stat(path.join(dir, name));
        if (st.isFile()) out.push({ fileId: name, size: st.size, used: st.mtimeMs });
      } catch (_) {
        // retiré entre-temps
      }
    }
    return out;
  }

  /** Garde au plus `maxBytes` (les plus anciens partent d'abord), sauf les versions de `keep`. */
  async function evict(maxBytes, keep = new Set()) {
    const items = (await list()).sort((a, b) => a.used - b.used);
    let total = items.reduce((n, i) => n + i.size, 0);
    let removed = 0;
    for (const item of items) {
      if (total <= maxBytes) break;
      if (keep.has(item.fileId) || inFlight.has(item.fileId)) continue;
      await fsp.unlink(path.join(dir, item.fileId)).catch(() => undefined);
      total -= item.size;
      removed += 1;
    }
    return { removed, total };
  }

  async function clear() {
    await fsp.rm(dir, { recursive: true, force: true });
  }

  async function usage() {
    return (await list()).reduce((n, i) => n + i.size, 0);
  }

  return { ensure, evict, clear, usage, pathFor };
}

module.exports = { createContentCache };
