'use strict';

/**
 * Barrière des messages IPC (docs/security.md, « IPC »).
 *
 * Un onglet web est un site quelconque : son preload (mots de passe, saisie automatique,
 * filtres cosmétiques du bloqueur) ne parle qu'à quelques canaux. Mais un renderer compromis
 * (faille de Chromium) peut envoyer n'importe quel message sur n'importe quel canal. Avant cette
 * barrière, beaucoup de gestionnaires ne vérifiaient pas l'expéditeur (`update-install-now`,
 * réglages, historique…).
 *
 * Règle, appliquée à TOUS les gestionnaires `ipcMain` (posée avant qu'aucun ne soit enregistré) :
 * - expéditeur de confiance = session de confiance (portail, session par défaut des vues de
 *   Lasco, coquille d'une fenêtre privée) ET cadre émetteur chargé depuis le portail ou un
 *   fichier de Lasco (`file:`) ;
 * - tout autre expéditeur (onglet web, fenêtre ouverte par un site, page d'un fournisseur OAuth
 *   affichée dans la fenêtre du portail, sous-cadre d'un autre site) n'atteint que les canaux de
 *   `webChannels`. Un message refusé est ignoré (`on`) ou rejeté (`handle`) et journalisé une
 *   fois par canal.
 *
 * - une page restreinte (fenêtre d'examen, docs/exam-mode.md : session et origine du portail, mais
 *   aucun pont du portail) n'atteint que ses propres canaux (`restrictWebContents`), ni ceux du
 *   portail ni ceux des pages web.
 *
 * - une page d'extension (`chrome-extension://<id>/…` : panneau latéral, popup, options) atteint
 *   aussi les canaux du routeur d'`electron-chrome-extensions` (`extensionChannels`), seulement
 *   au nom de sa propre extension (1er argument = identifiant de l'hôte de la page). Le routeur
 *   vérifie ensuite l'extension et ses permissions. Sans eux, tout `chrome.tabs.*`,
 *   `chrome.windows.*`, `chrome.sidePanel.*` d'une page d'extension renvoyait `undefined`.
 *
 * Une session est « web » par défaut : toute nouvelle partition d'onglets (profils, extensions…)
 * est donc fermée sans rien faire. Un nouveau canal appelé par une page web s'ajoute avec
 * `allowWebChannels`, et son gestionnaire vérifie lui-même l'onglet émetteur.
 */

const LISTENER_METHODS = ['on', 'addListener', 'once', 'prependListener', 'prependOnceListener'];
const HANDLER_METHODS = ['handle', 'handleOnce'];
const REMOVE_METHODS = ['removeListener', 'off'];

/** Canaux du routeur d'`electron-chrome-extensions` : `(event, extensionId, …)`. */
const EXTENSION_ROUTER_CHANNELS = ['crx-msg', 'crx-add-listener', 'crx-remove-listener'];
const EXTENSION_ID_RE = /^[a-p]{32}$/;

/** Page d'une extension qui parle en son propre nom. */
function isOwnExtensionCall(frameUrl, extensionId) {
  if (typeof frameUrl !== 'string' || typeof extensionId !== 'string' || !EXTENSION_ID_RE.test(extensionId)) return false;
  try {
    const url = new URL(frameUrl);
    return url.protocol === 'chrome-extension:' && url.hostname === extensionId;
  } catch (_) {
    return false;
  }
}

/**
 * Décision pure (testable sans Electron).
 * @param {{ channel: string, hasSender: boolean, sessionTrusted: boolean, frameUrl: string | null,
 *   isTrustedFrameUrl: (url: string) => boolean, webChannels: Set<string>,
 *   restrictedChannels?: Set<string> | null, extensionChannels?: Set<string> | null,
 *   args?: unknown[] }} input
 * @returns {boolean}
 */
function isIpcAllowed({
  channel,
  hasSender,
  sessionTrusted,
  frameUrl,
  isTrustedFrameUrl,
  webChannels,
  restrictedChannels = null,
  extensionChannels = null,
  args = [],
}) {
  // Page restreinte : ses canaux seulement, et toujours depuis une page de confiance.
  if (restrictedChannels) {
    if (!restrictedChannels.has(channel)) return false;
  } else if (webChannels.has(channel)) {
    return true;
  } else if (hasSender && extensionChannels && extensionChannels.has(channel) && isOwnExtensionCall(frameUrl, args[0])) {
    return true;
  }
  if (!hasSender || !sessionTrusted) return false;
  if (typeof frameUrl !== 'string' || !frameUrl) return false;
  let protocol;
  try {
    protocol = new URL(frameUrl).protocol;
  } catch (_) {
    return false;
  }
  if (protocol === 'file:') return true;
  try {
    return Boolean(isTrustedFrameUrl(frameUrl));
  } catch (_) {
    return false;
  }
}

/**
 * @param {{ isTrustedFrameUrl: (url: string) => boolean, webChannels?: Iterable<string>,
 *   log?: (message: string) => void }} options
 */
function createIpcGate({
  isTrustedFrameUrl,
  webChannels = [],
  extensionChannels = EXTENSION_ROUTER_CHANNELS,
  log = (m) => console.warn(m),
}) {
  const allowedWebChannels = new Set(webChannels);
  const allowedExtensionChannels = new Set(extensionChannels);
  const trustedSessions = new WeakSet();
  /** webContents id → canaux autorisés (pages restreintes). */
  const restricted = new Map();
  const reported = new Set();
  /** Écouteur d'origine → écouteur filtré, par canal (pour `removeListener`). */
  const wrappedByChannel = new Map();
  let installed = false;

  function senderInfo(event) {
    const sender = event && event.sender;
    if (!sender || typeof sender !== 'object') {
      return { hasSender: false, sessionTrusted: false, frameUrl: null, restrictedChannels: null };
    }
    let restrictedChannels = null;
    try {
      restrictedChannels = restricted.get(sender.id) || null;
    } catch (_) {
      restrictedChannels = null;
    }
    let sessionTrusted = false;
    try {
      sessionTrusted = Boolean(sender.session && trustedSessions.has(sender.session));
    } catch (_) {
      sessionTrusted = false;
    }
    let frameUrl = null;
    try {
      const frame = event.senderFrame;
      frameUrl = frame && !frame.isDestroyed?.() ? frame.url : null;
    } catch (_) {
      frameUrl = null;
    }
    return { hasSender: true, sessionTrusted, frameUrl, restrictedChannels };
  }

  function allows(event, channel, args = []) {
    const info = senderInfo(event);
    const ok = isIpcAllowed({
      channel,
      ...info,
      isTrustedFrameUrl,
      webChannels: allowedWebChannels,
      extensionChannels: allowedExtensionChannels,
      args,
    });
    if (!ok && !reported.has(channel)) {
      reported.add(channel);
      let origin = 'inconnue';
      try {
        origin = info.frameUrl ? new URL(info.frameUrl).origin : origin;
      } catch (_) {
        // origine illisible
      }
      log(`[ipc-gate] message « ${channel} » refusé (origine ${origin})`);
    }
    return ok;
  }

  function wrapListener(channel, listener) {
    return function gatedListener(event, ...args) {
      if (!allows(event, channel, args)) return undefined;
      return listener.call(this, event, ...args);
    };
  }

  function remember(channel, listener, wrapped) {
    if (!wrappedByChannel.has(channel)) wrappedByChannel.set(channel, new Map());
    wrappedByChannel.get(channel).set(listener, wrapped);
  }

  /** Pose la barrière sur `ipcMain`. À appeler avant tout `ipcMain.on` / `ipcMain.handle`. */
  function install(ipcMain) {
    if (installed) return;
    installed = true;
    for (const method of LISTENER_METHODS) {
      const original = ipcMain[method];
      if (typeof original !== 'function') continue;
      ipcMain[method] = function gatedRegister(channel, listener) {
        if (typeof listener !== 'function') return original.call(this, channel, listener);
        const wrapped = wrapListener(channel, listener);
        remember(channel, listener, wrapped);
        return original.call(this, channel, wrapped);
      };
    }
    for (const method of HANDLER_METHODS) {
      const original = ipcMain[method];
      if (typeof original !== 'function') continue;
      ipcMain[method] = function gatedHandle(channel, handler) {
        if (typeof handler !== 'function') return original.call(this, channel, handler);
        return original.call(this, channel, (event, ...args) => {
          if (!allows(event, channel, args)) throw new Error('forbidden');
          return handler(event, ...args);
        });
      };
    }
    for (const method of REMOVE_METHODS) {
      const original = ipcMain[method];
      if (typeof original !== 'function') continue;
      ipcMain[method] = function gatedRemove(channel, listener) {
        const byListener = wrappedByChannel.get(channel);
        const wrapped = byListener && byListener.get(listener);
        if (wrapped) byListener.delete(listener);
        return original.call(this, channel, wrapped || listener);
      };
    }
  }

  return {
    install,
    /** Session dont les pages sont à Lasco (portail, vues locales). Toute autre est « web ». */
    trustSession(ses) {
      if (ses && typeof ses === 'object') trustedSessions.add(ses);
    },
    isTrustedSession: (ses) => Boolean(ses && trustedSessions.has(ses)),
    /** Cette page (webContents) n'atteint que `channels` (fenêtre d'examen). */
    restrictWebContents(webContentsId, channels) {
      if (typeof webContentsId !== 'number') throw new TypeError('restrictWebContents needs a webContents id');
      restricted.set(webContentsId, new Set([...(channels || [])].filter((c) => typeof c === 'string' && c)));
    },
    unrestrictWebContents(webContentsId) {
      restricted.delete(webContentsId);
    },
    /** Canaux qu'une page web peut appeler (son gestionnaire vérifie l'onglet émetteur). */
    allowWebChannels(channels) {
      for (const channel of channels || []) if (typeof channel === 'string' && channel) allowedWebChannels.add(channel);
    },
    allows,
  };
}

module.exports = { createIpcGate, isIpcAllowed, EXTENSION_ROUTER_CHANNELS };
