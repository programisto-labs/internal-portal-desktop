const { contextBridge, ipcRenderer } = require('electron');

const APP_VERSION_ARG_PREFIX = '--lasco-app-version=';
const versionArg = process.argv.find((arg) => arg.startsWith(APP_VERSION_ARG_PREFIX));
const appVersion = versionArg
  ? versionArg.slice(APP_VERSION_ARG_PREFIX.length)
  : process.env.npm_package_version || '1.0.0';

function onUpdateStatusChanged(callback) {
  if (typeof callback !== 'function') {
    throw new TypeError('onUpdateStatusChanged requires a function callback.');
  }

  const handler = (_event, payload) => {
    callback(payload);
  };

  ipcRenderer.on('update-status-changed', handler);
  return () => {
    ipcRenderer.removeListener('update-status-changed', handler);
  };
}

function onOpenPortalTab(callback) {
  if (typeof callback !== 'function') {
    throw new TypeError('onOpenPortalTab requires a function callback.');
  }
  const handler = (_event, target) => callback(target);
  ipcRenderer.on('open-portal-tab', handler);
  return () => ipcRenderer.removeListener('open-portal-tab', handler);
}

function onBrowserTabState(callback) {
  if (typeof callback !== 'function') {
    throw new TypeError('onBrowserTabState requires a function callback.');
  }
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on('browser-tab-state', handler);
  return () => ipcRenderer.removeListener('browser-tab-state', handler);
}

// Links opened while the portal is still starting (Lasco launched as the default
// browser) arrive before the tab strip subscribes: keep them until it does.
const openRequestSubscribers = new Set();
const pendingOpenRequests = [];
ipcRenderer.on('browser-tab-open-request', (_event, payload) => {
  if (openRequestSubscribers.size === 0) {
    if (pendingOpenRequests.length < 20) pendingOpenRequests.push(payload);
    return;
  }
  for (const callback of openRequestSubscribers) callback(payload);
});

function onBrowserTabOpenRequest(callback, options) {
  if (typeof callback !== 'function') {
    throw new TypeError('onBrowserTabOpenRequest requires a function callback.');
  }
  openRequestSubscribers.add(callback);
  for (const payload of pendingOpenRequests.splice(0, pendingOpenRequests.length)) callback(payload);
  // `adoptPopups` : le portail sait reprendre une fenêtre fille sous `adoptedTabId`.
  ipcRenderer.send('browser-tab-open-ready', {
    adoptPopups: Boolean(options && options.adoptPopups === true),
  });
  return () => openRequestSubscribers.delete(callback);
}

function subscribe(channel, callback) {
  if (typeof callback !== 'function') {
    throw new TypeError(`${channel} listener requires a function callback.`);
  }
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

function invokeBrowserTab(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

const browserTabsBridge = {
  create: (payload) => invokeBrowserTab('browser-tab-create', payload),
  navigate: (payload) => invokeBrowserTab('browser-tab-navigate', payload),
  select: (payload) => invokeBrowserTab('browser-tab-select', payload),
  hide: () => invokeBrowserTab('browser-tab-hide'),
  close: (payload) => invokeBrowserTab('browser-tab-close', payload),
  goBack: (payload) => invokeBrowserTab('browser-tab-go-back', payload),
  goForward: (payload) => invokeBrowserTab('browser-tab-go-forward', payload),
  /** `{ tabId }` → `{ ok, index, entries: [{ url, title, offset }] }` (docs/tab-history.md). */
  getHistory: (payload) => invokeBrowserTab('browser-tab-get-history', payload),
  /** `{ tabId, offset }` : aller à une page de l'historique de l'onglet. */
  goToOffset: (payload) => invokeBrowserTab('browser-tab-go-to-offset', payload),
  reload: (payload) => invokeBrowserTab('browser-tab-reload', payload),
  /** `{ tabId, muted }` : couper ou réactiver le son de l'onglet web. */
  setMuted: (payload) => invokeBrowserTab('browser-tab-set-muted', payload),
  /** `{ tabId, pinnedUrl }` : onglet web épinglé, `pinnedUrl: null` = détaché (docs/pinned-tabs.md). */
  setPinned: (payload) => invokeBrowserTab('browser-tab-set-pinned', payload),
  /** Textes de la page « Site dangereux » dans la langue de la personne (docs/safe-browsing.md). */
  setSafeBrowsingTexts: (texts) => invokeBrowserTab('browser-tab-set-safe-browsing-texts', { texts }),
  stop: (payload) => invokeBrowserTab('browser-tab-stop', payload),
  setBounds: (payload) => invokeBrowserTab('browser-tab-set-bounds', payload),
  getState: (payload) => invokeBrowserTab('browser-tab-get-state', payload),
  getToolbarColor: (payload) => invokeBrowserTab('browser-tab-toolbar-color', payload),
  zoom: (payload) => invokeBrowserTab('browser-tab-zoom', payload),
  findInPage: (payload) => invokeBrowserTab('browser-tab-find', payload),
  stopFindInPage: (payload) => invokeBrowserTab('browser-tab-stop-find', payload),
  print: (payload) => invokeBrowserTab('browser-tab-print', payload),
  // « Enregistrer en PDF » dans les Téléchargements (docs/zoom-and-pdf.md).
  pdf: {
    /** Le portail traite l'action `save-pdf` (clic droit sur la page). */
    ready: () => invokeBrowserTab('browser-tab-pdf-ready'),
    /** `{ tabId }` : `{ ok, filename, item }`, `item` = élément de la liste des téléchargements. */
    saveTab: (payload) => invokeBrowserTab('browser-tab-save-pdf', payload),
  },
  capture: (payload) => invokeBrowserTab('browser-tab-capture', payload),
  copyScreenshot: (payload) => invokeBrowserTab('browser-tab-copy-screenshot', payload),
  /**
   * Aperçu au survol de la barre d'onglets (docs/tab-preview.md) : `{ tabId, refresh? }` →
   * `{ ok, thumbnail: { dataUrl, width, height, capturedAt } | null, memoryBytes, sleeping }`.
   */
  preview: (payload) => invokeBrowserTab('browser-tab-preview', payload),
  // Capture d'écran enregistrée dans les Téléchargements et copiée (docs/page-capture.md).
  screenshots: {
    /** Le portail traite `capture-full-page` / `capture-visible` (menu contextuel, ⌘⇧S). */
    ready: () => invokeBrowserTab('browser-tab-capture-ready'),
    /** `{ tabId, mode: 'full' | 'visible', target?: 'file' | 'assistant' }` : onglet web. */
    captureTab: (payload) => invokeBrowserTab('browser-tab-capture-save', payload),
    /** `{ rect, title, target? }` : partie visible d'une page du portail (rect dans la fenêtre). */
    capturePortal: (payload) => invokeBrowserTab('browser-portal-capture-save', payload),
    /** `{ rect }` : miniature JPEG de la page du portail affichée, pour l'aperçu des onglets (docs/tab-preview.md). */
    previewPortal: (payload) => invokeBrowserTab('browser-portal-preview-capture', payload),
  },
  openExternal: (payload) => invokeBrowserTab('browser-tab-open-external', payload),
  openDevTools: (payload) => invokeBrowserTab('browser-tab-open-devtools', payload),
  clearBrowsingData: () => invokeBrowserTab('browser-tab-clear-data'),
  // Informations du site (docs/site-permissions.md) : sécurité et autorisations retenues.
  siteInfo: (payload) => invokeBrowserTab('browser-tab-site-info', payload),
  setSitePermission: (payload) => invokeBrowserTab('browser-tab-set-site-permission', payload),
  resetSitePermissions: (payload) => invokeBrowserTab('browser-tab-reset-site-permissions', payload),
  /** `{ tabId, enabled }` : bloqueur de pubs sur le site de l'onglet (docs/adblock.md) ; la page est rechargée. */
  setSiteAdblock: (payload) => invokeBrowserTab('browser-tab-set-site-adblock', payload),
  openSiteSettings: () => invokeBrowserTab('browser-tab-open-site-settings'),
  historySuggest: (payload) => invokeBrowserTab('browser-history-suggest', payload),
  historyList: (payload) => invokeBrowserTab('browser-history-list', payload),
  historyRemove: (payload) => invokeBrowserTab('browser-history-remove', payload),
  historyClear: () => invokeBrowserTab('browser-history-clear'),
  /** Réglages > Importer depuis un autre navigateur : ouvre l'assistant dans le portail. */
  onOpenBrowserImport: (callback) => subscribe('browser-import-open', callback),
  // Search engine of the address bar and site search shortcuts (docs/search-engines.md).
  searchEngines: {
    get: () => invokeBrowserTab('browser-search-engines-get'),
    markUsed: (payload) => invokeBrowserTab('browser-search-engines-mark-used', payload),
    manage: () => invokeBrowserTab('browser-search-engines-manage'),
    onChange: (callback) => subscribe('browser-search-engines-changed', callback),
  },
  // Économiseur de mémoire (docs/tab-sleep.md) : délai réglé dans Lasco > Réglages…, repris par le portail.
  sleep: {
    get: () => invokeBrowserTab('browser-tab-sleep-get'),
    onChange: (callback) => subscribe('browser-tab-sleep-changed', callback),
    manage: () => invokeBrowserTab('browser-tab-sleep-manage'),
    /** `{ tabId }` : met l'onglet en veille tout de suite (hors onglet affiché). */
    now: (payload) => invokeBrowserTab('browser-tab-sleep', payload),
  },
  /**
   * Incrustation (docs/picture-in-picture.md) : `{ tabId, action?: 'toggle' | 'enter' | 'exit' }`. Appel en
   * cours : fenêtre flottante de Lasco ; sinon la vidéo qui lit. `→ { ok, pictureInPicture }`.
   */
  pictureInPicture: (payload) => invokeBrowserTab('browser-tab-picture-in-picture', payload),
  /** `{ texts }` : textes de la fenêtre flottante dans la langue de la personne. */
  setPictureInPictureTexts: (payload) => invokeBrowserTab('browser-tab-set-pip-texts', payload),
  /** `{ tabId, pinned }` : onglet épinglé, gardé éveillé par l'économiseur de mémoire (docs/many-tabs-perf.md). */
  setPinned: (payload) => invokeBrowserTab('browser-tab-set-pinned', payload),
  setOverlay: (payload) => invokeBrowserTab('browser-tab-set-overlay', payload),
  showTabContextMenu: (payload) => invokeBrowserTab('browser-tab-show-context-menu', payload),
  onTabContextMenuAction: (callback) => subscribe('browser-tab-context-menu-action', callback),
  agentAction: (payload) => invokeBrowserTab('browser-tab-agent-action', payload),
  /** Moteur des actions d'agent (docs/agent-actuation.md) : arbre d'accessibilité, garde des écritures, dépôt, dialogues. */
  agentCapabilities: Object.freeze({ engine: 'cdp', guard: true, upload: true, dialogs: true, hover: true }),
  /** `{ tabId, active }` : onglet piloté par un agent en arrière-plan (docs/agent-tabs.md). */
  setAgentControl: (payload) => invokeBrowserTab('browser-tab-set-agent-control', payload),
  // Password manager of the web tabs (docs/passwords.md). Captures arrive without the password.
  passwords: {
    setEnabled: (payload) => invokeBrowserTab('browser-password-set-enabled', payload),
    setSuggestions: (payload) => invokeBrowserTab('browser-password-set-suggestions', payload),
    takeCapture: (payload) => invokeBrowserTab('browser-password-take-capture', payload),
    dismissCapture: (payload) => invokeBrowserTab('browser-password-dismiss-capture', payload),
    fill: (payload) => invokeBrowserTab('browser-password-fill', payload),
    /** Code à usage unique (TOTP) dans le champ de code de la page, même hôte seulement. */
    fillOneTimeCode: (payload) => invokeBrowserTab('browser-password-fill-otp', payload),
    onCapture: (callback) => subscribe('browser-tab-password-capture', callback),
    onFillRequest: (callback) => subscribe('browser-tab-password-fill-request', callback),
    onAction: (callback) => subscribe('browser-tab-password-action', callback),
  },
  /**
   * Fournisseur de passkeys des onglets web (docs/passkeys-provider.md) : `onRequest` reçoit les demandes WebAuthn
   * des pages (origine, rpId et `clientDataJSON` posés par Desktop) ; le portail répond par `respond`.
   */
  passkeys: {
    version: 1,
    setEnabled: (payload) => invokeBrowserTab('browser-passkey-set-enabled', payload),
    respond: (payload) => invokeBrowserTab('browser-passkey-respond', payload),
    onRequest: (callback) => subscribe('browser-tab-passkey-request', callback),
    onCancel: (callback) => subscribe('browser-tab-passkey-cancel', callback),
  },
  // Form autofill of the web tabs (docs/form-autofill.md): names, addresses, e-mail, phone.
  autofill: {
    setProfiles: (payload) => invokeBrowserTab('browser-autofill-set-profiles', payload),
    /** Agent `browser_autofill`: fill the page's address form, on the host the tab shows now. */
    fill: (payload) => invokeBrowserTab('browser-autofill-fill', payload),
    onCapture: (callback) => subscribe('browser-tab-autofill-capture', callback),
    onUsed: (callback) => subscribe('browser-tab-autofill-used', callback),
    onAction: (callback) => subscribe('browser-tab-autofill-action', callback),
  },
  /**
   * Cartes bancaires du Coffre (docs/form-autofill.md, « Payment cards ») : suggestions sans numéro ni
   * cryptogramme ; la carte n'arrive qu'à `fill`, pour une demande née d'un choix de la personne.
   */
  cards: {
    setCards: (payload) => invokeBrowserTab('browser-cards-set', payload),
    fill: (payload) => invokeBrowserTab('browser-cards-fill', payload),
    onFillRequest: (callback) => subscribe('browser-tab-card-fill-request', callback),
    onAction: (callback) => subscribe('browser-tab-card-action', callback),
  },
  /**
   * Mode apprentissage du portail (docs/demonstration.md) : pendant un enregistrement, les gestes de confiance
   * faits dans les onglets web de la fenêtre (clic, saisie terminée, choix, case, envoi, Entrée). Jamais la
   * valeur d'un champ sensible ; rien en navigation privée ni pour les pages du portail.
   */
  demonstration: {
    setRecording: (payload) => invokeBrowserTab('browser-demonstration-set-recording', payload),
    onAction: (callback) => subscribe('browser-tab-demonstration-action', callback),
  },
  onState: onBrowserTabState,
  onOpenRequest: onBrowserTabOpenRequest,
  /** La page a fermé son onglet (`window.close()`, fenêtre de connexion OAuth) : { tabId }. */
  onClosed: (callback) => subscribe('browser-tab-closed', callback),
  onFindResult: (callback) => subscribe('browser-tab-find-result', callback),
  onShortcut: (callback) => subscribe('browser-tab-shortcut', callback),
};

/**
 * Host operations bridge (structured file ops on the user's computer, not the VM).
 * Exposed only when the page origin is the Lasco portal; main re-validates the sender natively.
 */
const PORTAL_ORIGIN_ARG_PREFIX = '--lasco-portal-origin=';
const portalOriginArg = process.argv.find((arg) => arg.startsWith(PORTAL_ORIGIN_ARG_PREFIX));
const portalOrigin = portalOriginArg ? portalOriginArg.slice(PORTAL_ORIGIN_ARG_PREFIX.length) : null;
/** internal-portal#2373: no agents (VM) ⇒ never a host bridge. */
const noAgents = process.argv.includes('--lasco-no-agents');
/** VM mode (docs/vm-mode.md): Desktop's own browser shell, loaded from a `file:` page of the app. */
const vmMode = process.argv.includes('--lasco-vm');
const exposeVmShell = vmMode && Boolean(globalThis.location) && globalThis.location.protocol === 'file:';
const vmShellBridge = {
  /** Tabs opened by the VM's browser daemon through the control endpoint: `{ tabId, url, active }`. */
  onTabOpened: (callback) => subscribe('vm-shell-tab-opened', callback),
  /** A tab the daemon activated: `{ tabId }`. */
  onTabActivated: (callback) => subscribe('vm-shell-tab-activated', callback),
  getInfo: () => ipcRenderer.invoke('vm-shell-info'),
  /** `{ mode: 'page' | 'desktop' }`: page alone (full screen) or the whole browser (docs/vm-mode.md). */
  onViewMode: (callback) => subscribe('vm-shell-view-mode', callback),
};
const exposeHostOps =
  !vmMode && !noAgents && Boolean(portalOrigin) && Boolean(globalThis.location) && globalThis.location.origin === portalOrigin;
const hostOpsBridge = {
  getCapabilities: () => ipcRenderer.invoke('host-ops-capabilities'),
  execute: (request) => ipcRenderer.invoke('host-ops-execute', request),
  cancel: (requestId) => ipcRenderer.invoke('host-ops-cancel', requestId),
  /**
   * Confirmations in the Lasco AI chat: Desktop announces a request (`request` / `size` / `resolved`),
   * the page reserves a placeholder and reports where it is. Desktop draws the card and its buttons.
   */
  onConfirm: (callback) => {
    if (typeof callback !== 'function') return () => undefined;
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('host-ops-confirm', listener);
    return () => ipcRenderer.removeListener('host-ops-confirm', listener);
  },
  placeConfirm: (id, placement) => ipcRenderer.send('host-ops-confirm-place', { id, placement }),
  pendingConfirms: () => ipcRenderer.invoke('host-ops-confirm-pending'),
  /** Profil > « Cet ordinateur ». Activer ouvre une confirmation native ; la page ne décide jamais seule. */
  settings: {
    status: () => ipcRenderer.invoke('host-ops-web-status'),
    disable: (feature) => ipcRenderer.invoke('host-ops-web-disable', feature),
    requestEnable: (feature) => ipcRenderer.invoke('host-ops-web-request-enable', feature),
    revokeAll: () => ipcRenderer.invoke('host-ops-web-revoke-all'),
    openSettings: () => ipcRenderer.invoke('host-ops-web-open-settings'),
  },
};

/**
 * Lasco Code workspace (IDE page): local git projects chosen natively, files, git, terminals.
 * Same exposure rule as hostOps; main re-validates the sender on every call.
 */
/**
 * Harnais de code : un agent lance Claude Code, Codex, Cursor ou Vibe sur un projet de Lasco Code.
 * Lancement confirmé par Desktop ; la page ne reçoit que les étapes et le résultat.
 */
const codeHarnessBridge = {
  /** `start` accepte `attachments: [{ name, url }]` (docs/host-ops.md, « Code harnesses »). */
  supportsAttachments: true,
  /** `start` accepte `model` (Claude Code, Codex) : passé au CLI en `--model`. */
  supportsModel: true,
  status: () => ipcRenderer.invoke('code-harness-status'),
  start: (request) => ipcRenderer.invoke('code-harness-start', request),
  stop: (runId) => ipcRenderer.invoke('code-harness-stop', runId),
  stopRequest: (requestId) => ipcRenderer.invoke('code-harness-stop-request', requestId),
  runs: () => ipcRenderer.invoke('code-harness-runs'),
  openLogin: (harness) => ipcRenderer.invoke('code-harness-open-login', harness),
  login: (harness) => ipcRenderer.invoke('code-harness-login', harness),
  retry: (runId) => ipcRenderer.invoke('code-harness-retry', runId),
  followUp: (runId, prompt) => ipcRenderer.invoke('code-harness-follow-up', runId, prompt),
  onEvent: (callback) => {
    if (typeof callback !== 'function') return () => undefined;
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('code-harness-event', listener);
    return () => ipcRenderer.removeListener('code-harness-event', listener);
  },
};

const codeWorkspaceBridge = {
  invoke: (method, payload) => ipcRenderer.invoke('code-workspace-invoke', { method, payload }),
  terminalWrite: (id, data) => ipcRenderer.send('code-terminal-input', { id, data }),
  terminalResize: (id, cols, rows) => ipcRenderer.send('code-terminal-resize', { id, cols, rows }),
  onTerminalData: (callback) => subscribe('code-terminal-data', callback),
  onTerminalExit: (callback) => subscribe('code-terminal-exit', callback),
  onFsChanged: (callback) => subscribe('code-fs-changed', callback),
};

/**
 * Detached tab windows (docs/tab-windows.md). Desktop passes the window role and, for a new
 * detached window, the tab it opens on. Decoded here without Node (sandboxed preload).
 */
const TAB_WINDOW_ARG_PREFIX = '--lasco-tab-window=';
function readTabWindowArg() {
  const arg = process.argv.find((a) => typeof a === 'string' && a.startsWith(TAB_WINDOW_ARG_PREFIX));
  if (!arg) return { role: 'main', initialTab: null, windowKey: null };
  try {
    const binary = atob(arg.slice(TAB_WINDOW_ARG_PREFIX.length));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return {
      role: parsed && parsed.role === 'detached' ? 'detached' : 'main',
      initialTab: parsed && parsed.initialTab && typeof parsed.initialTab === 'object' ? parsed.initialTab : null,
      windowKey: parsed && typeof parsed.windowKey === 'string' && parsed.windowKey ? parsed.windowKey : null,
    };
  } catch (_) {
    return { role: 'main', initialTab: null, windowKey: null };
  }
}
const tabWindowInfo = readTabWindowArg();

/**
 * Tab model (docs/tab-model.md): the tab list of this window, held by the main process.
 * `read()` is synchronous so the page's first render shows the restored strip.
 */
const tabModelBridge = tabWindowInfo.windowKey
  ? {
      version: 1,
      windowKey: tabWindowInfo.windowKey,
      read: () => {
        try {
          return ipcRenderer.sendSync('tab-model-read-sync');
        } catch (_) {
          return null;
        }
      },
      commit: (payload) => ipcRenderer.invoke('tab-model-commit', payload),
      onChange: (callback) => subscribe('tab-model-change', callback),
    }
  : undefined;
const tabWindowsBridge = {
  role: tabWindowInfo.role,
  initialTab: tabWindowInfo.initialTab,
  ready: () => ipcRenderer.invoke('tab-window-ready'),
  onAdopt: (callback) => subscribe('tab-window-adopt', callback),
  /**
   * `{ tab, screenX?, screenY?, float? }`. `float: true` (page du portail) : petite fenêtre toujours au
   * premier plan, l'onglet revient à la fermeture (docs/picture-in-picture.md).
   */
  detach: (payload) => ipcRenderer.invoke('tab-window-detach', payload),
  /** Desktop récent : `detach({ float: true })` est compris. */
  canFloat: true,
  attach: (payload) => ipcRenderer.invoke('tab-window-attach', payload),
  dragOut: (payload) => ipcRenderer.invoke('tab-window-drag-out', payload),
  dragCancel: () => ipcRenderer.invoke('tab-window-drag-cancel'),
  dragEnd: (payload) => ipcRenderer.invoke('tab-window-drag-end', payload),
  onDragHover: (callback) => subscribe('tab-window-drag-hover', callback),
  closeWindow: () => ipcRenderer.invoke('tab-window-close'),
  /** Load the spare window ahead of a detach (`{ href }`: the portal's new-tab path). */
  prewarm: (payload) => ipcRenderer.invoke('tab-window-prewarm', payload),
  /** ⌘N: open a new window on the new-tab page (`{ href }`: the portal's new-tab path). */
  openWindow: (payload) => ipcRenderer.invoke('tab-window-open', payload),
  // Recherche dans les onglets (⌘⇧A) : onglets des autres fenêtres Lasco.
  publishTabs: (payload) => ipcRenderer.invoke('tab-window-publish-tabs', payload),
  listTabs: () => ipcRenderer.invoke('tab-window-list-tabs'),
  activateTab: (payload) => ipcRenderer.invoke('tab-window-activate-tab', payload),
  onTabAction: (callback) => subscribe('tab-window-tab-action', callback),
};

/**
 * Synchronisation My Drive → dossier de cet ordinateur (docs/drive-sync.md). Le dossier se choisit
 * dans les Réglages de Desktop ; la page ne lit et n'écrit que dans ce dossier, une fois lié à son
 * compte. Même règle d'exposition que hostOps, sans dépendre des agents.
 */
const exposePortalBridges = Boolean(portalOrigin) && Boolean(globalThis.location) && globalThis.location.origin === portalOrigin;
const driveSyncBridge = {
  getConfig: () => ipcRenderer.invoke('drive-sync-get-config'),
  onConfigChange: (callback) => subscribe('drive-sync-config-changed', callback),
  bind: (payload) => ipcRenderer.invoke('drive-sync-bind', payload),
  report: (payload) => ipcRenderer.invoke('drive-sync-report', payload),
  openSettings: () => ipcRenderer.invoke('drive-sync-open-settings'),
  chooseFolder: () => ipcRenderer.invoke('drive-sync-choose-folder'),
  validateFolder: (payload) => ipcRenderer.invoke('drive-sync-validate-folder', payload),
  readManifest: (payload) => ipcRenderer.invoke('drive-sync-read-manifest', payload),
  writeManifest: (payload) => ipcRenderer.invoke('drive-sync-write-manifest', payload),
  stat: (payload) => ipcRenderer.invoke('drive-sync-stat', payload),
  writeFile: (payload) => ipcRenderer.invoke('drive-sync-write-file', payload),
  /** Miroir (docs/drive-sync.md) : la page reproduit exactement l'arborescence de My Drive. */
  mirror: 1,
  list: (payload) => ipcRenderer.invoke('drive-sync-list', payload),
  move: (payload) => ipcRenderer.invoke('drive-sync-move', payload),
  trash: (payload) => ipcRenderer.invoke('drive-sync-trash', payload),
  mkdir: (payload) => ipcRenderer.invoke('drive-sync-mkdir', payload),
  removeEmptyDir: (payload) => ipcRenderer.invoke('drive-sync-remove-empty-dir', payload),
  /** À la demande (docs/drive-on-demand.md) : jeton d'accès court du compte connecté, null à la déconnexion. */
  onDemand: 1,
  setOnDemandSession: (payload) => ipcRenderer.invoke('drive-sync-set-on-demand-session', payload),
  /** Ouvrir dans le Finder / l'Explorateur : `{ kind: 'root' | 'folder' | 'file', id, relativePath? }`. */
  reveal: (payload) => ipcRenderer.invoke('drive-sync-reveal', payload),
  locate: (payload) => ipcRenderer.invoke('drive-sync-locate', payload),
};

/**
 * Téléchargements des onglets web et des pages du portail (docs/downloads.md). La page agit par
 * identifiant, jamais par chemin ; le dossier se choisit dans les Réglages de Desktop.
 */
/**
 * Extensions Chrome des onglets web (docs/extensions.md) : barre d'outils (puzzle, boutons
 * épinglés, popups), page Extensions, demandes d'autorisation à l'installation.
 */
const browserExtensionsBridge = {
  /** La coquille affiche les demandes d'autorisation (`texts` : textes de secours, `locales`). */
  ready: (payload) => ipcRenderer.invoke('browser-extensions-ready', payload),
  list: (payload) => ipcRenderer.invoke('browser-extensions-list', payload),
  getActions: (payload) => ipcRenderer.invoke('browser-extensions-get-actions', payload),
  activateAction: (payload) => ipcRenderer.invoke('browser-extensions-activate-action', payload),
  install: (payload) => ipcRenderer.invoke('browser-extensions-install', payload),
  installUnpacked: () => ipcRenderer.invoke('browser-extensions-install-unpacked'),
  uninstall: (payload) => ipcRenderer.invoke('browser-extensions-uninstall', payload),
  setEnabled: (payload) => ipcRenderer.invoke('browser-extensions-set-enabled', payload),
  setPinned: (payload) => ipcRenderer.invoke('browser-extensions-set-pinned', payload),
  setSiteAccess: (payload) => ipcRenderer.invoke('browser-extensions-set-site-access', payload),
  setDeveloperMode: (payload) => ipcRenderer.invoke('browser-extensions-set-developer-mode', payload),
  setPolicy: (payload) => ipcRenderer.invoke('browser-extensions-set-policy', payload),
  acceptPermissions: (payload) => ipcRenderer.invoke('browser-extensions-accept-permissions', payload),
  checkForUpdates: () => ipcRenderer.invoke('browser-extensions-check-updates'),
  openOptions: (payload) => ipcRenderer.invoke('browser-extensions-open-options', payload),
  respondInstall: (payload) => ipcRenderer.invoke('browser-extensions-respond-install', payload),
  onChange: (callback) => subscribe('browser-extensions-changed', callback),
  onInstallRequest: (callback) => subscribe('browser-extensions-install-request', callback),
};

/** Apparence de la fenêtre : Lasco, Verre ou thème du Chrome Web Store (docs/themes.md). */
const browserThemesBridge = {
  version: 1,
  get: () => ipcRenderer.invoke('browser-themes-get'),
  setChoice: (payload) => ipcRenderer.invoke('browser-themes-set-choice', payload),
  uninstall: (payload) => ipcRenderer.invoke('browser-themes-uninstall', payload),
  onChange: (callback) => subscribe('browser-themes-changed', callback),
};

const downloadsBridge = {
  list: (payload) => ipcRenderer.invoke('downloads-list', payload),
  pause: (id) => ipcRenderer.invoke('downloads-pause', { id }),
  resume: (id) => ipcRenderer.invoke('downloads-resume', { id }),
  cancel: (id) => ipcRenderer.invoke('downloads-cancel', { id }),
  retry: (id) => ipcRenderer.invoke('downloads-retry', { id }),
  /** « Conserver quand même » d'un fichier signalé dangereux (docs/safe-browsing.md). */
  keepDangerous: (id) => ipcRenderer.invoke('downloads-keep-dangerous', { id }),
  open: (id) => ipcRenderer.invoke('downloads-open', { id }),
  show: (id) => ipcRenderer.invoke('downloads-show', { id }),
  remove: (id) => ipcRenderer.invoke('downloads-remove', { id }),
  clear: () => ipcRenderer.invoke('downloads-clear'),
  openDirectory: () => ipcRenderer.invoke('downloads-open-directory'),
  openSettings: () => ipcRenderer.invoke('downloads-open-settings'),
  onChanged: (callback) => subscribe('downloads-changed', callback),
};

/** Import from another browser of this computer (docs/browser-import.md). Portal windows only. */
const browserImportBridge = {
  list: () => ipcRenderer.invoke('browser-import-list'),
  /** `{ importId, browserId, profileId, kinds: { bookmarks, history, passwords } }`. */
  run: (payload) => ipcRenderer.invoke('browser-import-run', payload),
  /** Native open dialog, then reads the password CSV exported by a browser. */
  importPasswordsCsv: () => ipcRenderer.invoke('browser-import-passwords-csv'),
  /** `{ token }` → `{ ok, items: [{ url, username, password }] }`, once. */
  takePasswords: (payload) => ipcRenderer.invoke('browser-import-take-passwords', payload),
  discardPasswords: (payload) => ipcRenderer.invoke('browser-import-discard-passwords', payload),
  /** System Settings > Privacy > Full Disk Access (Safari). */
  openFullDiskAccessSettings: () => ipcRenderer.invoke('browser-import-open-full-disk-access'),
  onProgress: (callback) => subscribe('browser-import-progress', callback),
};

/** Real OS version: Chromium's user agent freezes it (macOS 10.15.7, Windows 10). */
function systemVersion() {
  try {
    return typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : undefined;
  } catch {
    return undefined;
  }
}

const desktopBridge = {
  platform: process.platform,
  version: appVersion,
  /** For the portal's analytics (lasco_client_os_version / lasco_client_arch). */
  osVersion: systemVersion(),
  arch: process.arch,
  /** darwin: main process draws native traffic lights (see trafficLightPosition in main.js) */
  windowControlsMode: process.platform === 'darwin' ? 'native' : 'html',
  close: () => ipcRenderer.invoke('window-close'),
  minimize: () => ipcRenderer.invoke('window-minimize'),
  maximize: () => ipcRenderer.invoke('window-maximize'),
  isMaximized: () => ipcRenderer.invoke('window-is-maximized'),
  updates: {
    getStatus: () => ipcRenderer.invoke('update-get-status'),
    checkNow: () => ipcRenderer.invoke('update-check-now'),
    installNow: () => ipcRenderer.invoke('update-install-now'),
    onStatusChanged: onUpdateStatusChanged
  },
  settings: {
    get: () => ipcRenderer.invoke('settings-get'),
    setOpenLinksInApp: (enabled) => ipcRenderer.invoke('settings-set-open-links-in-app', enabled),
    onChanged: (callback) => subscribe('settings-changed', callback)
  },
  tabs: {
    onOpenTarget: onOpenPortalTab
  },
  /** Relevé agrégé mémoire / CPU / nombre d'onglets, sans adresse ni titre (docs/many-tabs-perf.md). */
  perf: {
    snapshot: () => ipcRenderer.invoke('desktop-perf-snapshot')
  },
  browserTabs: browserTabsBridge,
  /** Coffre : vérification d'identité de l'OS avant d'afficher un mot de passe (docs/passwords.md). */
  vault: {
    verifyUser: (payload) => ipcRenderer.invoke('lasco-vault-verify-user', payload),
    resetVerification: () => ipcRenderer.invoke('lasco-vault-verify-reset'),
  },
  /** Clé du Coffre scellée par le trousseau de l'OS, descellée après vérification d'identité (docs/passkeys-provider.md). */
  vaultKeys: {
    available: () => ipcRenderer.invoke('lasco-vault-keys-available'),
    seal: (payload) => ipcRenderer.invoke('lasco-vault-keys-seal', payload),
    unseal: (payload) => ipcRenderer.invoke('lasco-vault-keys-unseal', payload),
    forget: (payload) => ipcRenderer.invoke('lasco-vault-keys-forget', payload),
  },
  tabWindows: tabWindowsBridge,
  tabModel: tabModelBridge,
  /**
   * « Fenêtre » menu of the menu bar: same options as the burger menu of the internal browser.
   * The page reports its state (labels, checkmarks) and runs the commands Desktop relays.
   */
  appMenu: {
    setState: (state) => ipcRenderer.send('app-menu-set-state', state),
    onCommand: (callback) => subscribe('app-menu-command', callback),
  },
  /**
   * Icône Lasco de la barre des menus (macOS) : la page envoie son résumé (à valider, en cours,
   * non lus ; `null` = déconnecté) et exécute les commandes choisies dans le popover. Voir docs/tray.md.
   */
  tray: {
    setState: (state) => ipcRenderer.send('tray-set-state', state),
    onCommand: (callback) => subscribe('tray-command', callback),
  },
  ...(noAgents && { noAgents: true }),
  ...(exposeVmShell && { vm: vmShellBridge }),
  ...(exposePortalBridges && tabWindowInfo.role === 'main' && { driveSync: driveSyncBridge }),
  ...(exposePortalBridges && { downloads: downloadsBridge }),
  ...(exposePortalBridges && !vmMode && { browserExtensions: browserExtensionsBridge }),
  ...(exposePortalBridges && !vmMode && { browserThemes: browserThemesBridge }),
  ...(exposePortalBridges && !vmMode && { browserImport: browserImportBridge }),
  /**
   * Profils de navigation (docs/browser-profiles.md) : `setContext({ owner, profileId, workspace })` avant les
   * onglets web de la fenêtre ; `forget({ owner, profileId })` efface un profil retiré de cet ordinateur.
   */
  ...(exposePortalBridges && !vmMode && {
    browserProfiles: {
      version: 1,
      setContext: (payload) => ipcRenderer.invoke('browser-profile-set-context', payload),
      getContext: () => ipcRenderer.invoke('browser-profile-get-context'),
      forget: (payload) => ipcRenderer.invoke('browser-profile-forget', payload),
    },
  }),
  /**
   * Réglages de Lasco Desktop depuis le menu ☰ du portail (docs/shortcuts.md) : sous Windows et Linux, la
   * fenêtre est sans cadre, le menu Fichier > Réglages… n'est donc pas visible.
   */
  ...(exposePortalBridges && !vmMode && {
    appSettings: { open: (section) => ipcRenderer.invoke('app-settings-open', section) },
  }),
  /**
   * Navigateur par défaut (écran de bienvenue du portail) : `get()` → `{ available, isDefault }` ;
   * `set()` demande à macOS (qui affiche sa propre confirmation). Réglages > Général > Navigateur sinon.
   */
  ...(exposePortalBridges && !vmMode && {
    defaultBrowser: {
      get: () => ipcRenderer.invoke('default-browser-get'),
      set: () => ipcRenderer.invoke('default-browser-set'),
    },
  }),
  /**
   * Mode examen sécurisé (docs/exam-mode.md) : `available` (clé d'attestation dans cette version, hors
   * mode VM) ; `start({ url, challenge, title })` ouvre la fenêtre d'examen → `{ ok: true }` ou
   * `{ ok: false, error: 'busy' | 'invalid-url' | 'unavailable' }`.
   */
  ...(exposePortalBridges && !vmMode && {
    examMode: Object.freeze({
      available: process.argv.includes('--lasco-exam-available'),
      start: (payload) => ipcRenderer.invoke('exam-mode-start', payload),
    }),
  }),
  /**
   * Fenêtre d'appel (docs/agent-call-window.md) : `window.open('', frameName)` ouvre une fenêtre sans cadre,
   * toujours au premier plan, où le portail dessine l'appel (Electron n'a pas Document Picture-in-Picture).
   * Focus de la fenêtre : le portail l'ouvre quand la personne part dans une autre app, comme Meet.
   */
  ...(exposePortalBridges && !vmMode && {
    callWindow: {
      supported: true,
      frameName: 'lasco-agent-call',
      /** La fenêtre de cette page a le focus (pas seulement une de ses vues). */
      isHostFocused: () => ipcRenderer.invoke('call-window-host-focused'),
      /** `{ focused }` à chaque focus ou perte de focus de la fenêtre (autre app, autre fenêtre). */
      onHostFocusChange: (callback) => subscribe('call-window-host-focus', callback),
    },
  }),
  /** Navigation privée (docs/private-browsing.md) : menu ☰ du navigateur du portail. */
  ...(exposePortalBridges && !vmMode && {
    privateBrowsing: { openWindow: () => ipcRenderer.invoke('private-window-open') },
  }),
  ...(exposeHostOps && { hostOps: hostOpsBridge, codeWorkspace: codeWorkspaceBridge, codeHarness: codeHarnessBridge }),
  setBadgeCount: (count) => ipcRenderer.invoke('lasco-set-badge-count', count),
  notify: (payload) => ipcRenderer.invoke('lasco-notify', payload),
  closeNotification: (tag) => ipcRenderer.invoke('lasco-close-notification', tag),
  getNotificationPermission: () => ipcRenderer.invoke('lasco-notification-permission'),
  openNotificationSettings: () => ipcRenderer.invoke('lasco-open-notification-settings'),
  onNotificationClick: (callback) => subscribe('lasco-notification-open', callback),
};

contextBridge.exposeInMainWorld('lascoDesktop', desktopBridge);
contextBridge.exposeInMainWorld('programistoDesktop', desktopBridge);
