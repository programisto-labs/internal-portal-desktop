'use strict';

/**
 * Branchement des extensions sur les fenêtres de Lasco Desktop (docs/extensions.md) : rappels des
 * gestionnaires d'onglets, onglets et fenêtres demandés par les extensions, pont IPC de la coquille.
 */

const { getExtensionsService } = require('./index');
const { getThemesService } = require('../themes');

const DEFAULT_PROFILE_ID = 'default';

/**
 * Profil d'une partition d'onglets web. Profils de navigation (docs/browser-profiles.md) :
 * `persist:bp-<propriétaire>-<profil>-<workspace>` → `<propriétaire>-<profil>` (une installation
 * par profil, chargée dans chaque workspace du profil). Sinon le profil par défaut.
 */
function profileIdForPartition(partition) {
  const match = /^persist:bp-([a-z0-9]+)-(default|bp_[0-9a-f]{16})-/i.exec(String(partition || ''));
  return match ? `${match[1]}-${match[2]}` : DEFAULT_PROFILE_ID;
}
const CHANGE_CHANNEL = 'browser-extensions-changed';
const THEMES_CHANGE_CHANNEL = 'browser-themes-changed';

/**
 * La bibliothèque rappelle `selectTab` à chaque changement d'onglet actif, y compris quand c'est Lasco
 * qui le lui annonce (`onTabSelected`, onglet créé). Relayer ce rappel au portail renvoyait au portail
 * la sélection qu'il venait de faire : deux sélections rapprochées (connexion Stripe : fenêtre ouverte
 * puis retour à l'onglet) se renvoyaient leurs échos à l'infini, l'onglet actif basculait ~200 fois
 * par seconde. Seul un changement demandé par une extension (`chrome.tabs.update({ active })`) est relayé.
 */
function createSelectionEchoGuard() {
  let depth = 0;
  return {
    /** Lasco annonce un changement à la bibliothèque : ses rappels de sélection sont des échos. */
    fromLasco(fn) {
      depth += 1;
      try {
        return fn();
      } finally {
        depth -= 1;
      }
    },
    get echoing() {
      return depth > 0;
    },
  };
}

function createExtensionsWiring({ electron, userDataDir, chromeVersion, portalWindows, isProtectedUrl, protectedOrigins }) {
  const { BrowserWindow, ipcMain } = electron;
  const themes = getThemesService({ electron, userDataDir });
  const service = getExtensionsService({ electron, userDataDir, chromeVersion, isProtectedUrl, protectedOrigins, themes });
  /** Fenêtres ouvertes par `chrome.windows.create({ type: 'popup' })`. */
  const extensionWindows = new Set();
  const selection = createSelectionEchoGuard();

  function managers() {
    const out = [];
    for (const entry of portalWindows.values()) {
      if (entry.tabManager && entry.win && !entry.win.isDestroyed()) out.push(entry);
    }
    return out;
  }

  function ownerOf(webContents) {
    if (!webContents || webContents.isDestroyed()) return null;
    for (const entry of managers()) {
      const tabId = entry.tabManager.tabIdOfWebContents(webContents);
      if (tabId) return { entry, tabId };
    }
    return null;
  }

  function targetEntry(windowId) {
    const all = managers();
    if (typeof windowId === 'number') {
      const match = all.find((e) => e.win.id === windowId);
      if (match) return match;
    }
    const focused = BrowserWindow.getFocusedWindow();
    return all.find((e) => focused && e.win.id === focused.id) || all.find((e) => e.role === 'main') || all[0] || null;
  }

  function openTab({ url, active = true, windowId } = {}) {
    const entry = targetEntry(windowId);
    if (!entry) return null;
    const webContents = entry.tabManager.openExtensionTab({ url, active });
    return webContents ? { webContents, window: entry.win } : null;
  }

  /**
   * Onglets que Lasco ferme lui-même (croix, ⌘W, `window.close()` de la page) : la bibliothèque
   * rappelle `removeTab` quand elle oublie l'onglet, ce n'est pas une demande de fermeture.
   */
  const closedByLasco = new WeakSet();

  function tabAction(webContents, action) {
    // Page qui s'est fermée seule (`window.close()`) : vue déjà détruite, rien à relayer.
    // Y toucher lèverait « Object has been destroyed » dans le processus principal.
    if (!webContents || webContents.isDestroyed()) return;
    const owner = ownerOf(webContents);
    if (!owner) {
      // Onglet d'une fenêtre ouverte par une extension : la fenêtre se ferme avec lui.
      const win = BrowserWindow.fromWebContents(webContents);
      if (action === 'close' && win && extensionWindows.has(win)) win.close();
      if (action === 'activate' && win && !win.isDestroyed()) win.focus();
      return;
    }
    const { entry, tabId } = owner;
    if (action === 'activate') entry.win.focus();
    entry.win.webContents.send('tab-window-tab-action', { tabId, action });
  }

  async function createWindow(details = {}) {
    const urls = Array.isArray(details.url) ? details.url : details.url ? [details.url] : [];
    if (details.type === 'popup' || details.type === 'panel') {
      const session = currentSession();
      if (!session) throw new Error('No browser session.');
      const win = new BrowserWindow({
        width: Math.max(200, Number(details.width) || 420),
        height: Math.max(200, Number(details.height) || 600),
        ...(Number.isFinite(details.left) ? { x: details.left } : {}),
        ...(Number.isFinite(details.top) ? { y: details.top } : {}),
        show: details.state !== 'minimized',
        autoHideMenuBar: true,
        webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      extensionWindows.add(win);
      win.on('closed', () => extensionWindows.delete(win));
      service.addTab(session, win.webContents, win);
      win.webContents.setWindowOpenHandler(({ url }) => {
        openTab({ url, active: true });
        return { action: 'deny' };
      });
      if (urls[0]) void win.loadURL(urls[0]).catch(() => {});
      return win;
    }
    // Fenêtre « normale » : les onglets s'ouvrent dans la fenêtre Lasco au premier plan.
    const entry = targetEntry();
    if (!entry) throw new Error('No window.');
    for (const url of urls) entry.tabManager.openExtensionTab({ url, active: true });
    return entry.win;
  }

  function currentSession() {
    const entry = targetEntry();
    return entry ? entry.tabManager.browserSession() : null;
  }

  function setExtensionSidePanel(panel, windowId) {
    const entry = targetEntry(windowId);
    if (!entry || !entry.tabManager || typeof entry.tabManager.setExtensionSidePanel !== 'function') {
      return { ok: false, error: 'no-window' };
    }
    return entry.tabManager.setExtensionSidePanel(panel);
  }

  function getExtensionSidePanel(windowId) {
    const entry = targetEntry(windowId);
    if (!entry || !entry.tabManager || typeof entry.tabManager.getExtensionSidePanel !== 'function') return null;
    return entry.tabManager.getExtensionSidePanel();
  }

  function clearExtensionSidePanel(extensionId) {
    for (const entry of managers()) {
      if (!entry.tabManager || typeof entry.tabManager.getExtensionSidePanel !== 'function') continue;
      const current = entry.tabManager.getExtensionSidePanel();
      if (current && current.extensionId === extensionId) entry.tabManager.setExtensionSidePanel(null);
    }
  }

  const sessionHooks = {
    createTab: openTab,
    // `chrome.tabs.update({ active: true })` d'une extension ; jamais l'écho d'une sélection de Lasco.
    selectTab: (webContents) => {
      if (selection.echoing) return;
      tabAction(webContents, 'activate');
    },
    // `chrome.tabs.remove` d'une extension. Aussi rappelé quand la bibliothèque oublie un onglet
    // fermé par Lasco ou par la page : ignoré, sinon la coquille recevrait une fermeture en double.
    removeTab: (webContents) => {
      if (!webContents || closedByLasco.has(webContents)) return;
      tabAction(webContents, 'close');
    },
    createWindow,
    isExtensionWindow: (win) => extensionWindows.has(win),
    windowForWebContents: (webContents) => {
      const owner = ownerOf(webContents);
      if (owner) return owner.entry.win;
      try {
        const win = BrowserWindow.fromWebContents(webContents);
        return win && portalWindows.has(win.id) ? win : null;
      } catch (_) {
        return null;
      }
    },
    setExtensionSidePanel,
    getExtensionSidePanel,
    clearExtensionSidePanel,
  };

  /** Rappels du gestionnaire d'onglets d'une fenêtre du portail. */
  function managerHooks(win) {
    return {
      onSession: (browserSession, { partition } = {}) =>
        service.attachSession(browserSession, { profileId: profileIdForPartition(partition), hooks: sessionHooks }),
      // `addTab` rend aussi l'onglet actif chez la bibliothèque : sans garde, un onglet ouvert en
      // arrière-plan passait au premier plan.
      onTabCreated: (webContents) => selection.fromLasco(() => service.addTab(webContents.session, webContents, win)),
      onTabSelected: (webContents) => selection.fromLasco(() => service.selectTab(webContents.session, webContents)),
      onTabDestroyed: (webContents) => {
        closedByLasco.add(webContents);
        service.removeTab(webContents.session, webContents);
      },
      contextMenuItems: (webContents, params) => service.contextMenuItems(webContents.session, webContents, params),
    };
  }

  /**
   * Matière native de la fenêtre (macOS) : Verre veut voir le bureau et les autres apps à travers
   * la coquille, donc un flou léger (`under-window`) au lieu de la barre latérale teintée de macOS
   * (`sidebar`, matière de toujours). Windows garde Mica, Linux n'a pas de flou.
   */
  function syncWindowMaterial(entry) {
    if (process.platform !== 'darwin' || !entry || !entry.win || entry.win.isDestroyed()) return;
    if (entry.isPrivate || (entry.tabManager && entry.tabManager.isPrivate)) return;
    let profileId = DEFAULT_PROFILE_ID;
    try {
      const ctx = entry.tabManager && entry.tabManager.browserSession ? service.contextFor(entry.tabManager.browserSession()) : null;
      if (ctx) profileId = ctx.profileId;
      else if (entry.browserContext && entry.browserContext.profileId) profileId = profileIdForPartition(entry.browserContext.partition);
    } catch (_) {
      // Contexte pas encore posé : profil par défaut.
    }
    const material = themes.getChoice(profileId) === 'glass' ? 'under-window' : 'sidebar';
    if (entry.vibrancyMaterial === material) return;
    entry.vibrancyMaterial = material;
    try {
      entry.win.setVibrancy(material);
    } catch (_) {
      // Fenêtre sans flou (ancienne version de macOS) : rien à faire.
    }
  }

  // Thèmes (docs/themes.md) : chaque fenêtre relit l'apparence de son profil.
  themes.onChange(({ profileId }) => {
    for (const entry of portalWindows.values()) {
      if (!entry.win || entry.win.isDestroyed()) continue;
      entry.win.webContents.send(THEMES_CHANGE_CHANNEL, { profileId });
      syncWindowMaterial(entry);
    }
  });

  /** Profil des onglets web de la fenêtre principale (Réglages de Lasco). */
  function mainProfileId() {
    const entry = [...portalWindows.values()].find((e) => e.role === 'main' && e.tabManager && e.win && !e.win.isDestroyed());
    const ctx = entry && entry.tabManager.browserSession ? service.contextFor(entry.tabManager.browserSession()) : null;
    return ctx ? ctx.profileId : DEFAULT_PROFILE_ID;
  }

  service.onChange(({ profileId }) => {
    for (const entry of portalWindows.values()) {
      if (!entry.win || entry.win.isDestroyed()) continue;
      entry.win.webContents.send(CHANGE_CHANNEL, { profileId });
    }
  });

  /**
   * Pont `lascoDesktop.browserExtensions` (coquille seulement : `isShellSender(event)`).
   * La session visée est celle des onglets web de la fenêtre qui appelle.
   */
  function registerIpc({ isShellSender, tabManagerFor }) {
    const contextOf = (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const manager = win && tabManagerFor(win);
      if (!manager || manager.isPrivate) return null;
      const browserSession = manager.browserSession();
      return { ctx: service.contextFor(browserSession), win, manager };
    };
    const handle = (channel, fn) =>
      ipcMain.handle(channel, async (event, payload) => {
        if (!isShellSender(event)) return { ok: false, error: 'forbidden' };
        const target = contextOf(event);
        if (!target || !target.ctx) return { ok: false, error: 'unavailable' };
        try {
          return await fn(target, payload && typeof payload === 'object' ? payload : {}, event);
        } catch (error) {
          return { ok: false, error: 'failed', message: error && error.message };
        }
      });
    const webContentsIdOf = (manager, tabId) => {
      const wc = typeof tabId === 'string' ? manager.webContentsOf(tabId) : null;
      return wc ? wc.id : null;
    };
    handle('browser-extensions-ready', ({ ctx }, payload, event) => {
      service.setPromptSupport(ctx, event.sender.id, { texts: payload.texts, locales: payload.locales });
      return { ok: true, version: 1 };
    });
    handle('browser-extensions-list', ({ ctx }, payload) => ({ ok: true, ...service.list(ctx, { locales: payload.locales || ctx.locales }) }));
    handle('browser-extensions-get-actions', async ({ ctx, manager }, { tabId }) => ({
      ok: true,
      actions: await service.getActions(ctx, { webContentsId: webContentsIdOf(manager, tabId) }),
    }));
    handle('browser-extensions-activate-action', ({ ctx, manager, win }, { id, tabId, anchor }) =>
      service.activateAction(ctx, {
        id,
        webContentsId: webContentsIdOf(manager, tabId),
        anchor,
        windowId: win && win.id,
      }),
    );
    handle('browser-extensions-install', ({ ctx, win }, { idOrUrl }) => service.installFromStore(ctx, idOrUrl, { win }));
    handle('browser-extensions-install-unpacked', ({ ctx, win }) => service.installUnpacked(ctx, { win }));
    handle('browser-extensions-uninstall', ({ ctx }, { id }) => service.uninstall(ctx, { id }));
    handle('browser-extensions-set-enabled', ({ ctx }, payload) => service.setEnabled(ctx, payload));
    handle('browser-extensions-set-pinned', ({ ctx }, payload) => service.setPinned(ctx, payload));
    handle('browser-extensions-set-site-access', ({ ctx }, payload) => service.setSiteAccess(ctx, payload));
    handle('browser-extensions-set-developer-mode', ({ ctx }, payload) => service.setDeveloperMode(ctx, payload));
    handle('browser-extensions-set-policy', ({ ctx }, payload) => service.setPolicy(ctx, payload.policy || payload));
    handle('browser-extensions-accept-permissions', ({ ctx }, payload) => service.acceptPendingPermissions(ctx, payload));
    handle('browser-extensions-check-updates', ({ ctx }) => service.checkForUpdates(ctx));
    handle('browser-extensions-open-options', ({ ctx }, payload) => service.openOptions(ctx, payload));
    handle('browser-extensions-respond-install', (_target, payload) => service.respondInstall(payload));
    // Pont `lascoDesktop.browserThemes` : apparence du profil des onglets web de la fenêtre.
    handle('browser-themes-get', ({ ctx }) => themes.getState(ctx.profileId));
    handle('browser-themes-set-choice', ({ ctx }, { choice }) => themes.setChoice(ctx.profileId, choice));
    handle('browser-themes-uninstall', ({ ctx }, { id }) => themes.uninstall(ctx.profileId, id));
  }

  return { service, themes, mainProfileId, syncWindowMaterial, managerHooks, registerIpc, extensionWindows };
}

module.exports = { createExtensionsWiring, createSelectionEchoGuard, profileIdForPartition, CHANGE_CHANNEL, THEMES_CHANGE_CHANNEL };
