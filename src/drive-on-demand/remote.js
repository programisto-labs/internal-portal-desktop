'use strict';

/**
 * Lecture de My Drive par le processus principal de Desktop, avec le jeton d'accès court confié
 * par la page (docs/drive-on-demand.md, « Session »). Mêmes routes que la synchro complète.
 */
const MAX_DEPTH = 32;
const TIMEOUT_MS = 30 * 1000;

class RemoteError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function createRemote({ apiBase, getSession, fetchImpl = globalThis.fetch }) {
  async function json(path) {
    const session = getSession();
    if (!session || session.expiresAt <= Date.now()) throw new RemoteError('not-authenticated');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(`${apiBase.replace(/\/+$/, '')}${path}`, {
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'X-Workspace-Slug': session.workspaceSlug,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
    } catch (_) {
      throw new RemoteError('network');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) throw new RemoteError('not-authenticated');
    if (res.status === 403 || res.status === 404) throw new RemoteError('not-found');
    if (!res.ok) throw new RemoteError('network');
    const body = await res.json().catch(() => null);
    if (!body) throw new RemoteError('network');
    return body.data !== undefined ? body.data : body;
  }

  /** Relevé complet depuis la racine ; un dossier illisible fait échouer tout le relevé. */
  async function fetchListing() {
    const overview = await json('/user-document-admin/overview');
    const rootFolderId = overview && overview.root && overview.root._id;
    if (!rootFolderId) throw new RemoteError('network');
    const folders = [];
    const files = [];
    const seen = new Set();
    const walk = async (folderId, depth) => {
      if (depth > MAX_DEPTH || seen.has(folderId)) return;
      seen.add(folderId);
      const contents = await json(`/user-document-admin/folders/${encodeURIComponent(folderId)}?withSizes=1`);
      for (const f of contents.files || []) {
        files.push({ refId: f._id, folderId, fileId: f.fileId, fileName: f.fileName, size: f.size, updatedAt: f.updatedAt });
      }
      for (const sub of contents.subfolders || []) {
        folders.push({ id: sub._id, parentId: folderId, name: sub.name });
        await walk(sub._id, depth + 1);
      }
    };
    await walk(rootFolderId, 0);
    return { rootFolderId, folders, files };
  }

  /** URL présignée du contenu (courte durée). */
  async function downloadUrl(fileId) {
    const data = await json(`/edrm-storage/files/${encodeURIComponent(fileId)}/download`);
    const url = data && data.url;
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw new RemoteError('network');
    return url;
  }

  return { fetchListing, downloadUrl };
}

module.exports = { createRemote, RemoteError };
