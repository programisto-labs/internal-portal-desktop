'use strict';

/**
 * My Drive à la demande (docs/drive-on-demand.md) : emplacement « Lasco » de l'OS (macOS File
 * Provider), fichiers téléchargés à l'ouverture.
 *
 * Desktop tient l'emplacement (création, retrait, signal toutes les 60 s) et y dépose la session
 * que la page du portail lui confie : jeton d'accès court seulement, jamais le jeton de
 * rafraîchissement. L'extension lit My Drive avec ce jeton.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_GROUP = '48UZ7QZ7W5.fr.lasco.desktop';
const SIGNAL_MS = 60 * 1000;
const MAX_TOKEN = 8192;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Identifiant du domaine : stable pour (compte, workspace), sans rien révéler de l'un ni de l'autre. */
function domainIdFor(userId, workspaceSlug) {
  return `lasco-${crypto.createHash('sha256').update(`${userId}\0${workspaceSlug}`).digest('hex').slice(0, 24)}`;
}

function cleanSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { userId, workspaceSlug, accessToken, expiresAt } = raw;
  if (typeof userId !== 'string' || !userId || userId.length > 128) return null;
  if (typeof workspaceSlug !== 'string' || !SLUG.test(workspaceSlug)) return null;
  if (typeof accessToken !== 'string' || accessToken.length < 16 || accessToken.length > MAX_TOKEN || /\s/.test(accessToken)) return null;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  const displayName = typeof raw.workspaceName === 'string' && raw.workspaceName.trim() ? raw.workspaceName.trim().slice(0, 80) : workspaceSlug;
  return { userId, workspaceSlug, accessToken, expiresAt, displayName };
}

/** macOS 13 (Darwin 22) au moins : emplacement sur un autre disque, suppression qui garde les téléchargements. */
function macosSupported(release = os.release()) {
  return Number.parseInt(String(release).split('.')[0], 10) >= 22;
}

function createMacOnDemand({
  store,
  apiBase,
  platform = process.platform,
  osRelease = os.release(),
  addonPath,
  loadAddon = (p) => require(p),
  groupDir = path.join(os.homedir(), 'Library', 'Group Containers', APP_GROUP),
  fsImpl = fs,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  log = () => {},
} = {}) {
  let addon = null;
  let addonError = null;
  let timer = null;
  let pending = Promise.resolve();

  function backend() {
    if (addon || addonError) return addon;
    if (platform !== 'darwin' || !macosSupported(osRelease)) {
      addonError = 'unsupported-platform';
      return null;
    }
    try {
      if (!addonPath || !fsImpl.existsSync(addonPath)) throw new Error('missing');
      addon = loadAddon(addonPath);
    } catch (_) {
      // Build de développement ou non signé : l'extension n'est pas dans l'app.
      addonError = 'not-installed';
    }
    return addon;
  }

  const status = () => ({ supported: Boolean(backend()), reason: addonError, smart: store.get().smart });

  function fileFor(prefix, domainId) {
    return path.join(groupDir, `${prefix}-${domainId}.json`);
  }

  function writeSession(domainId, session) {
    fsImpl.mkdirSync(groupDir, { recursive: true });
    const file = fileFor('session', domainId);
    const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const body = JSON.stringify({
      userId: session.userId,
      workspaceSlug: session.workspaceSlug,
      apiBase,
      accessToken: session.accessToken,
      expiresAt: session.expiresAt,
    });
    fsImpl.writeFileSync(tmp, body, { mode: 0o600 });
    fsImpl.renameSync(tmp, file);
  }

  function forgetFiles(domainId, { keepSnapshot = false } = {}) {
    for (const prefix of keepSnapshot ? ['session'] : ['session', 'snapshot']) {
      try {
        fsImpl.unlinkSync(fileFor(prefix, domainId));
      } catch (_) {
        // déjà absent
      }
    }
  }

  function startSignals() {
    if (timer) return;
    timer = setIntervalImpl(() => void signal(), SIGNAL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function stopSignals() {
    if (timer) clearIntervalImpl(timer);
    timer = null;
  }

  async function signal() {
    const a = backend();
    const smart = store.get().smart;
    if (!a || !smart) return false;
    try {
      await a.signal(smart.domainId);
      return true;
    } catch (err) {
      log('signal', err && err.message);
      return false;
    }
  }

  /** Retire l'emplacement actif ; les fichiers téléchargés sont gardés par macOS (dossier rendu). */
  async function removeActive() {
    const a = backend();
    const smart = store.get().smart;
    stopSignals();
    if (!smart) return { ok: true };
    forgetFiles(smart.domainId);
    store.setSmart(null);
    if (!a) return { ok: true };
    try {
      const preserved = await a.removeDomain(smart.domainId);
      return { ok: true, preserved: preserved || null };
    } catch (err) {
      log('remove', err && err.message);
      return { ok: false, error: 'unknown' };
    }
  }

  /**
   * Session du compte connecté, envoyée par la page à chaque nouveau jeton (null : déconnexion).
   * Crée l'emplacement au premier passage ; un autre compte ou workspace le remplace.
   */
  async function setSession(raw) {
    const c = store.get();
    if (!c.enabled || c.mode !== 'smart') return { ok: false, error: 'disabled' };
    const a = backend();
    if (!a) return { ok: false, error: addonError || 'desktop-unavailable' };
    if (raw === null) {
      if (c.smart) forgetFiles(c.smart.domainId, { keepSnapshot: true });
      return { ok: true };
    }
    const session = cleanSession(raw);
    if (!session) return { ok: false, error: 'invalid-session' };
    const domainId = domainIdFor(session.userId, session.workspaceSlug);
    if (c.smart && c.smart.domainId !== domainId) await removeActive();
    const current = store.get().smart;
    try {
      writeSession(domainId, session);
    } catch (err) {
      log('session', err && err.message);
      return { ok: false, error: 'permission-denied' };
    }
    if (!current || current.domainId !== domainId) {
      try {
        await a.addDomain({ id: domainId, displayName: session.displayName });
      } catch (err) {
        log('add', err && err.message);
        forgetFiles(domainId);
        return { ok: false, error: 'unknown' };
      }
      let rootPath = null;
      try {
        rootPath = await a.rootPath(domainId);
      } catch (_) {
        // l'emplacement apparaît dans le Finder même si le chemin n'est pas encore connu
      }
      store.setSmart({ domainId, userId: session.userId, workspaceSlug: session.workspaceSlug, displayName: session.displayName, rootPath });
    }
    startSignals();
    void signal();
    return { ok: true };
  }

  /** Le réglage a changé (mode, activation) : l'emplacement suit. */
  function onConfigChange(config) {
    pending = pending.then(async () => {
      if (!config.enabled || config.mode !== 'smart') await removeActive();
    });
    return pending;
  }

  /** Chemin affiché dans le Finder d'un élément (`root`, `folder:<id>`, `file:<refId>`), ou null. */
  async function locate(itemId) {
    const a = backend();
    const smart = store.get().smart;
    if (!a || !smart || typeof a.itemPath !== 'function') return null;
    try {
      const p = await a.itemPath(smart.domainId, itemId);
      return typeof p === 'string' && fsImpl.existsSync(p) ? p : null;
    } catch (_) {
      return null; // pas encore dans l'emplacement (relevé à venir)
    }
  }

  return { status, setSession, signal, removeActive, onConfigChange, locate };
}

module.exports = { createMacOnDemand, domainIdFor, cleanSession, macosSupported, APP_GROUP };
