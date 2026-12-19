const { app, BrowserWindow, WebContentsView, webContents, clipboard, ipcMain, nativeImage, nativeTheme, dialog, shell, Menu, Notification, screen, Tray, globalShortcut, session, systemPreferences, net, safeStorage } = require('electron');
const { wireCallWindow, registerCallWindowIpc } = require('./agent-call/call-window');
const { createPortalCallMonitor } = require('./agent-call/portal-call-monitor');
const bundledFront = require('./bundled-front');
// app:// must be privileged before ready. The handler is installed once the bundle is accepted.
bundledFront.registerPrivilegedScheme();
const { installPortalMediaPermissions } = require('./media-permissions');
const { installScreenShare } = require('./browser-tabs/screen-share');
const { openScreenSharePicker, findScreenShareSource } = require('./browser-tabs/screen-share-picker');
const { configurePlatformPasskeys } = require('./passkeys');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { autoUpdater } = require('electron-updater');
const {
  createBrowserTabManager,
  sharedSitePermissions,
  sharedAdblock,
  BROWSER_PARTITION,
  sharedExternalAppPermissions,
  HISTORY_WHEEL_CHANNEL,
} = require('./browser-tabs/manager');
const { captureFilename, captureVisible } = require('./browser-tabs/page-capture');
const { THUMBNAIL_WIDTH, THUMBNAIL_JPEG_QUALITY } = require('./browser-tabs/tab-preview');
const { pdfFilename } = require('./browser-tabs/page-pdf');
const { createExtensionsWiring, THEMES_CHANGE_CHANNEL } = require('./extensions/wiring');
const { PERMISSION_NAMES, siteOrigin } = require('./browser-tabs/site-permissions');
const { sanitizeBrowserUrl } = require('./browser-tabs/url');
const { createOnboardingCheckoutOpener } = require('./onboarding-checkout');
const { createSettingsStore, extractPortalTarget, buildBrowserOpenRequest, THEME_SOURCES } = require('./link-handling');
const {
  TAB_SLEEP_DELAY_CHOICES,
  TAB_SLEEP_MAX_LIVE_CHOICES,
  normalizeSiteHost,
  resolveTabSleepDelayMs,
} = require('./browser-tabs/tab-sleep');
const { summarizeAppMetrics } = require('./perf-metrics');
const { floatBounds, normalizePipTexts } = require('./browser-tabs/picture-in-picture');
const { attachFloatBar } = require('./browser-tabs/call-float');
const {
  classifyIncomingUrl,
  defaultBrowserSnapshot,
  setAsDefaultBrowser,
  createPendingWebUrls,
} = require('./default-browser');
const { buildTabMenuTemplate, resolveWindowMenuActions } = require('./browser-tabs/tab-menu');
const { createHistoryStore } = require('./browser-tabs/history');
const { createSitePermissionStore } = require('./browser-tabs/site-permissions');
const { createExternalAppPermissionStore } = require('./browser-tabs/external-apps');
const {
  resolveBrowserContext,
  sameBrowserContext,
  createMigratedPartitionsStore,
} = require('./browser-profiles/context');
const { createBrowserProfileRegistry } = require('./browser-profiles/registry');
const { registerBrowserImportIpc } = require('./browser-import/ipc');
const { createSearchEngineStore } = require('./browser-tabs/search-engines');
const { createDownloadsStore } = require('./downloads/store');
const { createDownloadService } = require('./downloads/service');
const { createSafeBrowsingService } = require('./safe-browsing/service');
const { resolveEndpoint, createSafeBrowsingTransport, createFileStorage } = require('./safe-browsing/transport');
const { assessDownloadDanger } = require('./safe-browsing/downloads');
const { PASSWORD_PAGE_CHANNELS } = require('./browser-tabs/passwords');
const {
  actionFromSwipe,
  actionFromAppCommand,
  portalHistoryKeyEvents,
  createGestureCooldown,
} = require('./browser-tabs/history-gesture');
const { commandPaletteMessage, commandPaletteShellKind } = require('./browser-tabs/shell-shortcuts');
const { FORM_AUTOFILL_PAGE_CHANNELS } = require('./browser-tabs/form-autofill');
const { CARD_PAGE_CHANNELS } = require('./browser-tabs/card-autofill');
const { DEMONSTRATION_PAGE_CHANNELS } = require('./browser-tabs/demonstration');
const { createVaultAuth } = require('./vault-auth');
const { createVaultKeys } = require('./vault-keys');
const {
  sanitizeTabDescriptor,
  sanitizeTabSummary,
  encodeTabWindowArg,
  findWindowAtPoint,
  buildDetachedWindowBounds,
  createAdoptQueue,
  resolveTabDropTarget,
  followPosition,
  isPortalPath,
  isSpareWindowUsable,
  buildNewWindowBounds,
} = require('./tab-windows');
const {
  APP_MENU_COMMANDS,
  normalizeAppMenuState,
  buildApplicationMenuTemplate,
  isOpenSettingsShortcut,
} = require('./app-menu');
const { buildAboutInfo } = require('./about/about-info');
const { showLascoPrompt } = require('./prompt-modal/prompt-modal');
const { createTabModel, createWindowKey, MAIN_WINDOW_KEY } = require('./tab-model');
const { createTabSessionStore } = require('./tab-session-store');
const {
  PRIVATE_WINDOW_ARG,
  PRIVATE_WINDOW_BACKGROUND,
  newPrivatePartition,
  isDeniedInPrivate,
} = require('./private-window/rules');
const { resolveAttestationKey } = require('./exam-window/rules');
const { createExamModeController } = require('./exam-window/window');
const {
  applyBadgeCount,
  showAgentNotification,
  closeDesktopNotification,
  readNotificationPermission,
  notificationSettingsTarget,
} = require('./agent-notifications');
const { createHostOpsStore, createJournal } = require('./host-ops/store');
const { createHostOpsService } = require('./host-ops/service');
const { createConfirm } = require('./host-ops/confirm');
const { isTrustedHostOpsSender } = require('./host-ops/trust');
const { urlOrigin, sameOrigin } = require('./url-origin');
const { createForcedUpdateScheduler, FORCED_UPDATE_MAX_DEFER_MS } = require('./forced-update');
const {
  createSecurityFloor,
  fetchMinimumVersion,
  SECURITY_CHECK_INTERVAL_MS,
} = require('./security/minimum-version');
const {
  isVmMode,
  applyVmSettings,
  controlPortFrom,
  writeControlToken,
  createVmControlServer,
  cdpTargetIdOf,
  viewModeFrom,
  VM_USER_AGENT_TOKEN,
  VM_DISABLED_FEATURES,
} = require('./vm-mode');
const { createHostOpsWebSettings, buildEnableDialog } = require('./host-ops/web-settings');
const { createInlineConfirm } = require('./host-ops/inline-confirm');
const { createHarnessRunner } = require('./code-harness/runner');
const { createHarnessPermissions } = require('./code-harness/permissions');
const { buildShellPlan, shellGrantCovers, maskSecrets } = require('./host-ops/shell');
const { createRunHistory } = require('./code-harness/history');
const { HARNESSES } = require('./code-harness/harnesses');
const { getLoginEnv } = require('./code-workspace/login-env');
const { createGitRunner } = require('./code-workspace/git');
const { createProjectStore } = require('./code-workspace/projects');
const { createFileOps } = require('./code-workspace/files');
const { createTerminalManager } = require('./code-workspace/terminals');
const { createWatcherManager } = require('./code-workspace/watcher');
const { createCodeWorkspaceService } = require('./code-workspace/service');
const { createCodeAgentOps } = require('./code-workspace/agent-ops');
const { createDriveSyncStore } = require('./drive-sync/store');
const { createDriveSyncFsOps } = require('./drive-sync/fs-ops');
const { registerDriveSyncIpc, driveSyncSettingsState } = require('./drive-sync/ipc');
const { createDriveOnDemand } = require('./drive-on-demand');
const { createTrayController } = require('./tray/tray');
const { normalizePortalTrayState, TRAY_PORTAL_COMMANDS, buildTrayView, mainWindowNeedsFullPace } = require('./tray/tray-state');
const { SHORTCUT_IDS, DEFAULT_SHORTCUTS, formatAccelerator, updateShortcut, acceleratorFromKeyEvent } = require('./background-mode');
const { trayPlaceLabel } = require('./tray/tray-platform');
const { createIpcGate } = require('./security/ipc-gate');
const { parseExternalAppUrl } = require('./browser-tabs/external-apps');
const { createHttpsFirst } = require('./browser-tabs/https-first');

/** HTTPS d'abord (docs/security.md) : un état pour toutes les fenêtres normales, en mémoire. */
let httpsFirstState = null;
function getHttpsFirst() {
  if (!httpsFirstState) httpsFirstState = createHttpsFirst({ isEnabled: () => getSettings().httpsFirstEnabled !== false });
  return httpsFirstState;
}
const { WEB_PAGE_CHANNELS: ADBLOCK_PAGE_CHANNELS } = require('./browser-tabs/adblock');
const { WEBSTORE_IPC_CHANNELS } = require('./extensions/webstore-ipc');
const { PASSKEY_PAGE_CHANNELS } = require('./browser-tabs/passkeys');

/**
 * Barrière IPC (docs/security.md) : posée avant tout gestionnaire. Une page web (onglet, fenêtre
 * ouverte par un site, page OAuth dans la fenêtre du portail) n'atteint que les canaux de ses preloads.
 */
const ipcGate = createIpcGate({
  isTrustedFrameUrl: (url) => isPortalNavigationUrl(url),
  webChannels: [
    ...PASSWORD_PAGE_CHANNELS,
    ...FORM_AUTOFILL_PAGE_CHANNELS,
    ...CARD_PAGE_CHANNELS,
    // Gestes d'une démonstration (docs/demonstration.md) : le gestionnaire vérifie l'onglet, l'adresse et l'enregistrement.
    ...DEMONSTRATION_PAGE_CHANNELS,
    ...ADBLOCK_PAGE_CHANNELS,
    // Demandes WebAuthn des pages (docs/passkeys-provider.md) : le gestionnaire vérifie l'onglet et l'origine.
    ...PASSKEY_PAGE_CHANNELS,
    HISTORY_WHEEL_CHANNEL,
    // Page du Chrome Web Store seulement : le gestionnaire ignore toute autre origine.
    ...WEBSTORE_IPC_CHANNELS,
  ],
});
ipcGate.install(ipcMain);
// Aucune page n'embarque de <webview> (balise désactivée partout) : refusé aussi si une page l'active.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});
const {
  LOGIN_HIDDEN_ARG,
  linuxLaunchPath,
  windowsLaunchPath,
  autostartDir,
  createLinuxAutostart,
  launchedHidden,
} = require('./login-item');

// Chromium draws the video PiP window and controls the video audio directly.
const chromiumFeatures = new Set(
  app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean),
);
chromiumFeatures.add('PictureInPictureMuteControl');
// On Linux, global shortcuts need the desktop portal to work under Wayland.
if (process.platform === 'linux') chromiumFeatures.add('GlobalShortcutsPortal');
app.commandLine.appendSwitch('enable-features', [...chromiumFeatures].join(','));

// Set app name as early as possible so macOS menu bar shows "Lasco" instead of "Electron" in dev
app.setName('Lasco');

function getTargetMainWindow(browserWindow) {
  const win = browserWindow || BrowserWindow.getFocusedWindow() || mainWindowRef;
  if (!win || win.isDestroyed()) return null;
  return win;
}

/** ⌘W / Ctrl+W → close active portal tab (not the Electron window). */
function sendCloseActiveTab(browserWindow) {
  const win = getTargetMainWindow(browserWindow);
  if (!win) return;
  win.webContents.send('browser-tab-shortcut', { tabId: '', action: 'close-tab' });
}

/** Page state reported by the portal for the « Fenêtre » menu (labels, checkmarks). */
let appMenuState = null;

/** Relays a « Fenêtre » menu command to the portal page of the main window. */
function sendAppMenuCommand(command) {
  if (!APP_MENU_COMMANDS.includes(command)) return;
  const focused = BrowserWindow.getFocusedWindow();
  const win = focused && portalWindows.has(focused.id) ? focused : mainWindowRef;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  // Les commandes agissent dans la page du portail (barre d'adresse du nouvel onglet,
  // palette…) : le clavier doit la rejoindre, même s'il était dans un onglet web.
  win.webContents.focus();
  win.webContents.send('app-menu-command', { command });
}

/**
 * Replace Electron's default menu so ⌘W is not bound to Close Window.
 * Without this, the macOS default accelerator closes the app before our tab handler runs.
 * Rebuilt whenever the page reports a new state (see `app-menu-set-state`).
 */
function installApplicationMenu() {
  // Épreuve en cours (docs/exam-mode.md) : son menu minimal reste ; le normal revient à la fermeture.
  if (examModeController && examModeController.isActive()) return;
  const template = buildApplicationMenuTemplate({
    isMac: process.platform === 'darwin',
    state: appMenuState,
    closeTab: (browserWindow) => sendCloseActiveTab(browserWindow),
    closeWindow: (browserWindow) => {
      const win = getTargetMainWindow(browserWindow);
      if (win) win.close();
    },
    openSettings: () => openSettings('general'),
    openAbout: () => openAbout(),
    send: sendAppMenuCommand,
    openPrivateWindow: (browserWindow) => openPrivateWindow(browserWindow),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const isDev = process.env.NODE_ENV === 'development';
const remotePortalUrl = process.env.LASCO_PORTAL_URL
  || (isDev ? 'http://localhost:3001/' : 'https://app.lascoapp.com');
let PORTAL_URL = remotePortalUrl;
let PORTAL_ORIGIN = urlOrigin(PORTAL_URL);
/** Set when the TanStack client is served from app://. Null means the remote web app. */
let bundledRuntime = null;
/**
 * internal-portal#2373: Desktop launched without AI agents (e.g. inside a VM).
 * Host operations are then never exposed: the VM must not become a path to the physical computer.
 */
/** Lasco Desktop inside the Lasco computer (docs/vm-mode.md): web tabs only, no portal, no agents. */
const VM_MODE = isVmMode();
const NO_AGENTS = VM_MODE || process.argv.includes('--no-agents') || process.env.LASCO_DESKTOP_NO_AGENTS === '1';
const VM_ARG_FOR_PRELOAD = '--lasco-vm';
const PORTAL_ORIGIN_ARG_PREFIX = '--lasco-portal-origin=';
const NO_AGENTS_ARG = '--lasco-no-agents';

/**
 * Mode examen sécurisé (docs/exam-mode.md). Clé d'attestation : en développement la variable
 * `LASCO_EXAM_ATTESTATION_KEY`, sinon le module écrit au build (scripts/write-exam-attestation-key.js).
 * Jamais journalisée. Sans clé (ou en mode VM), `examMode.available` vaut false.
 */
const EXAM_ATTESTATION_KEY = resolveAttestationKey({
  isDev,
  env: process.env,
  loadGenerated: () => require('./exam-window/attestation-key.generated'),
});
const EXAM_AVAILABLE_ARG = '--lasco-exam-available';
function examModeAvailable() {
  return !VM_MODE && Boolean(EXAM_ATTESTATION_KEY);
}
/** @type {ReturnType<typeof createExamModeController> | null} */
let examModeController = null;
function getExamMode() {
  if (examModeController) return examModeController;
  let iconPath = null;
  try {
    iconPath = getIconPath();
  } catch (_) {
    iconPath = null;
  }
  examModeController = createExamModeController({
    BrowserWindow,
    Menu,
    dialog,
    clipboard,
    getPortalOrigin: () => PORTAL_ORIGIN,
    getAttestationKey: () => EXAM_ATTESTATION_KEY,
    isAvailable: examModeAvailable,
    preloadPath: path.join(__dirname, 'exam-window', 'exam-preload.js'),
    appVersion: app.getVersion(),
    platform: process.platform,
    // Reconnexion pendant l'épreuve : fournisseurs de connexion et autorisation de l'API, comme la fenêtre principale.
    isAuthProviderUrl: (url) => isOAuthProviderNavigationUrl(url) || isApiHostNavigationUrl(url),
    rewriteExternalNavigation: (url) =>
      bundledRuntime ? bundledFront.rewriteExternalNavigation(url, bundledRuntime.publicOrigin) : null,
    loadUrl: (win, url) => loadMainPortalUrl(win, url),
    ipcGate,
    suspendShortcuts: suspendGlobalShortcuts,
    shortcutsSuspended: () => shortcutsSuspended,
    resumeShortcuts: resumeGlobalShortcuts,
    restoreMenu: installApplicationMenu,
    focusPortal: () => showMainWindow(),
    iconPath,
  });
  return examModeController;
}

const AUTO_RETRY_INTERVAL_MS = 5000;
/** Mises à jour imposées (docs/updates.md) : une nouvelle version est vue dans l'heure. */
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const APP_VERSION_ARG_PREFIX = '--lasco-app-version=';

const updateState = {
  status: 'idle',
  currentVersion: app.getVersion(),
  availableVersion: null,
  downloadedVersion: null,
  progressPercent: 0,
  error: null
};

let updateCheckIntervalId = null;

/** Deep link: lasco://open?target=%2Fslug%2Fworkspace%2Fadmin%2Fplan%3Fcheckout%3Dsuccess */
const LASCO_PROTOCOL = 'lasco';
let pendingInitialPortalFullUrl = null;
let mainWindowRef = null;
/**
 * Every window that shows the portal: the main one and detached tab windows (docs/tab-windows.md).
 * Each has its own native browser views (`tabManager`, created on first use).
 * @type {Map<number, { win: BrowserWindow, role: 'main' | 'detached', tabManager: ReturnType<typeof createBrowserTabManager> | null }>}
 */
const portalWindows = new Map();

/**
 * Tab model (docs/tab-model.md): the tabs of every portal window, saved in `tab-session.json`.
 * Pages commit their strip; main-process changes are pushed back to the window's page.
 */
let tabModel = null;
let tabSession = null;
function getTabModel() {
  if (tabModel) return tabModel;
  tabSession = createTabSessionStore({ dir: app.getPath('userData') });
  tabModel = createTabModel({
    onPersist: () => tabSession.schedule(),
    onChange: (windowKey, scope, strip, { origin }) => {
      if (origin !== 'main') return;
      for (const entry of portalWindows.values()) {
        if (entry.windowKey !== windowKey || entry.spare || entry.win.isDestroyed()) continue;
        entry.win.webContents.send('tab-model-change', { scope, strip });
      }
    },
    // chrome.tabs-like events (created, removed, updated, moved, activated, attached, detached):
    // the hook for extensions and later features (`tabModelEvents.on('event', …)`).
    onEvents: (windowKey, events) => {
      for (const event of events) tabModelEvents.emit('event', { windowKey, ...event });
    },
  });
  tabModel.load(tabSession.read());
  tabSession.bind(() => tabModel.serialize());
  return tabModel;
}
const tabModelEvents = new (require('events').EventEmitter)();
tabModelEvents.setMaxListeners(50);

/** Clamp saved bounds to a connected display (a screen unplugged since). */
function visibleWindowBounds(bounds) {
  if (!bounds) return null;
  try {
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(bounds.width, area.width);
    const height = Math.min(bounds.height, area.height);
    const x = Math.min(Math.max(bounds.x, area.x), area.x + area.width - width);
    const y = Math.min(Math.max(bounds.y, area.y), area.y + area.height - height);
    return { x, y, width, height };
  } catch (_) {
    return { width: bounds.width, height: bounds.height };
  }
}

function saveTabWindowBounds(entry) {
  if (!entry || entry.spare || entry.win.isDestroyed() || entry.win.isMinimized() || entry.win.isFullScreen()) return;
  getTabModel().setBounds(entry.windowKey, entry.win.getNormalBounds());
}

/**
 * Full screen / maximized, saved with the bounds. Not while quitting or closing (the window
 * leaves full screen on its way out), nor while hidden in the menu bar (hideMainWindow leaves
 * full screen first, the next show puts it back).
 */
function saveTabWindowDisplayState(entry) {
  if (!entry || entry.spare || entry.displayStateFrozen || entry.hiddenFromFullScreen || isQuitting) return;
  if (entry.win.isDestroyed()) return;
  const state = entry.win.isFullScreen() ? 'fullscreen' : entry.win.isMaximized() ? 'maximized' : null;
  getTabModel().setDisplayState(entry.windowKey, state);
}

/** Saved full screen / maximized, applied once the window is on screen (now, or at its first show). */
function applySavedDisplayState(win, state, { hidden = false } = {}) {
  const apply = () => {
    if (win.isDestroyed()) return;
    if (state === 'fullscreen' && !win.isFullScreen()) win.setFullScreen(true);
    else if (state === 'maximized' && !win.isMaximized()) win.maximize();
  };
  if (hidden) win.once('show', apply);
  else apply();
}

let detachedWindowsRestored = false;
/** Restart: reopen the detached windows of the last session, each on its tabs (once). */
function restoreDetachedTabWindows() {
  if (detachedWindowsRestored || VM_MODE) return;
  detachedWindowsRestored = true;
  for (const saved of getTabModel().windowsToRestore()) {
    if (!isPortalPath(saved.startHref)) continue;
    createWindow({
      role: 'detached',
      windowKey: saved.key,
      startHref: saved.startHref,
      bounds: visibleWindowBounds(saved.bounds),
      inactive: true,
    });
  }
}
/** One history file for every window. */
let browserHistoryStore = null;
/** Tabs moved into a window before its page is ready to adopt them. */
const tabAdoptQueue = createAdoptQueue({
  send: (windowId, tab) => {
    const entry = portalWindows.get(windowId);
    if (entry && !entry.win.isDestroyed()) entry.win.webContents.send('tab-window-adopt', tab);
  },
});
/** @type {ReturnType<typeof createSettingsStore> | null} */
let settingsStore = null;

function getSettingsStore() {
  if (!settingsStore) {
    settingsStore = createSettingsStore(path.join(app.getPath('userData'), 'settings.json'));
  }
  return settingsStore;
}

/** My Drive → dossier de cet ordinateur (Réglages > My Drive, docs/drive-sync.md). Désactivé par défaut. */
let driveSyncStore = null;

function getDriveSyncStore() {
  if (!driveSyncStore) driveSyncStore = createDriveSyncStore(path.join(app.getPath('userData'), 'drive-sync.json'));
  return driveSyncStore;
}

/** Module natif de My Drive à la demande, par plateforme (scripts/build-drive-on-demand.mjs). */
function driveOnDemandAddonPath() {
  const name = { darwin: 'lasco_file_provider.node', win32: 'lasco_cloud_files.node', linux: 'lasco_drive_fuse.node' }[process.platform];
  if (!name) return null;
  if (app.isPackaged) return path.join(process.resourcesPath, 'native', name);
  // macOS : l'extension doit être dans Lasco.app, jamais en développement.
  if (process.platform === 'darwin') return null;
  return path.join(__dirname, '..', 'build', 'native', `${process.platform}-${process.arch}`, name);
}

/** My Drive à la demande (docs/drive-on-demand.md). */
let driveOnDemand = null;
function getDriveOnDemand() {
  if (!driveOnDemand) {
    driveOnDemand = createDriveOnDemand({
      store: getDriveSyncStore(),
      // Jamais fourni par la page : l'API du portail distant, même avec le front embarqué.
      apiBase: `${urlOrigin(remotePortalUrl)}/__proxy_api`,
      addonPath: driveOnDemandAddonPath(),
      cacheRoot: path.join(app.getPath('userData'), 'drive-on-demand-cache'),
      stateDir: app.getPath('userData'),
      log: (step, detail) => console.warn(`[drive-on-demand] ${step}`, detail || ''),
    });
  }
  return driveOnDemand;
}

/** Host operations (agent file ops on this computer). Disabled until enabled in Desktop options. */
let hostOpsStore = null;
let hostOpsJournal = null;
let hostOpsService = null;
let hostOpsWebSettings = null;
let hostOpsInlineConfirm = null;
let harnessRunner = null;
let harnessPermissions = null;

/** Événements d'une exécution de harnais vers le portail (cadre principal, origine du portail seulement). */
function sendHarnessEvent(event) {
  scheduleTrayRefresh();
  const win = mainPortalWindow();
  if (!win || win.webContents.isDestroyed()) return;
  try {
    if (urlOrigin(win.webContents.getURL()) !== PORTAL_ORIGIN) return;
  } catch (_) {
    return;
  }
  win.webContents.send('code-harness-event', event);
}

function ensureHarnessRunner() {
  if (!harnessRunner) {
    // ensureHostOps crée le store et la confirmation en carte (avec la boîte native en repli).
    ensureHostOps();
    const core = ensureCodeCore();
    harnessPermissions = createHarnessPermissions({
      confirm: async (req) => {
        const answer = await hostOpsInlineConfirm.confirm(req);
        // Journal : projet et commande masquée (ou outil), jamais de sortie.
        hostOpsJournal.add({
          requestId: req.requestId,
          agentId: req.agentId,
          agentName: req.agentName,
          operation: req.operation,
          source: req.projectRoot,
          destination: req.operation === 'code.harness_command' ? maskSecrets(req.command || '') : req.toolName,
          decision: answer,
          outcome: answer === 'once' || answer === 'always' || answer === 'run' ? 'allowed' : 'denied',
        });
        return answer;
      },
      buildPlan: (request) => buildShellPlan(require('fs').promises, request, { homeDir: app.getPath('home') }),
      findShellGrant: (ctx, plan) =>
        hostOpsStore
          .listGrants()
          .find(
            (g) =>
              g.userId === ctx.userId &&
              g.deviceId === hostOpsStore.getDeviceId() &&
              g.agentId === ctx.agentId &&
              shellGrantCovers(g, plan)
          ) || null,
      addShellGrant: (grant) =>
        hostOpsStore.addGrant({
          userId: grant.userId,
          deviceId: hostOpsStore.getDeviceId(),
          agentId: grant.agentId,
          agentName: grant.agentName,
          operation: 'shell.run',
          commandPrefix: grant.commandPrefix,
          cwdRoots: grant.cwdRoots,
        }),
    });
    harnessRunner = createHarnessRunner({
      permissions: harnessPermissions,
      isEnabled: () => hostOpsStore.isHarnessEnabled(),
      getProject: (userId, projectId) => core.projects.get(userId, projectId),
      getEnv: () => getLoginEnv(),
      emit: sendHarnessEvent,
      // Cartes « sous-agent » gardées après un redémarrage de l'app.
      history: createRunHistory(path.join(app.getPath('userData'), 'code-harness-runs.json')),
      // Worktrees créés par Desktop pour Codex et Vibe quand un autre harnais occupe le projet (worktree.js).
      worktreesDir: path.join(app.getPath('userData'), 'harness-worktrees'),
      confirm: async (req) => {
        const grant = hostOpsStore
          .listGrants()
          .find(
            (g) =>
              g.operation === 'code.delegate' &&
              g.userId === req.userId &&
              g.agentId === req.agentId &&
              g.deviceId === hostOpsStore.getDeviceId() &&
              g.harness === req.harness &&
              (g.destinationRoots || []).includes(req.projectRoot)
          );
        if (grant) return 'grant';
        const answer = await hostOpsInlineConfirm.confirm({ ...req, allowPersistent: true });
        if (answer === 'always') {
          hostOpsStore.addGrant({
            userId: req.userId,
            deviceId: hostOpsStore.getDeviceId(),
            agentId: req.agentId,
            agentName: req.agentName,
            operation: 'code.delegate',
            harness: req.harness,
            destinationRoots: [req.projectRoot],
          });
        }
        return answer;
      },
    });
  }
  return harnessRunner;
}

/** Ouvre un Terminal sur la commande de connexion du harnais (macOS) ; ailleurs, la page affiche la commande. */
function openHarnessLogin(harnessId) {
  const def = HARNESSES[harnessId];
  if (!def) return { ok: false };
  if (process.platform !== 'darwin') return { ok: true, opened: false, command: def.loginCommand };
  const script = `tell application "Terminal" to do script ${JSON.stringify(def.loginCommand)}\ntell application "Terminal" to activate`;
  require('child_process').execFile('osascript', ['-e', script], () => undefined);
  return { ok: true, opened: true, command: def.loginCommand };
}
/** Native confirmation cards: webContents id -> { id, onDecide, onSize }. */
const confirmCards = new Map();

function mainPortalWindow() {
  return mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : null;
}

/** A native card view over the chat placeholder (separate `file:` web contents, no access from the portal). */
function createConfirmCardView(id, { onDecide, onSize }) {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'host-ops', 'confirm-card-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  view.setBackgroundColor('#00000000');
  if (typeof view.setBorderRadius === 'function') view.setBorderRadius(18);
  const wc = view.webContents;
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  confirmCards.set(wc.id, { id, onDecide, onSize });
  let ready = false;
  let pendingSpec = null;
  let pendingArm = false;
  const send = (channel, payload) => {
    if (!wc.isDestroyed()) wc.send(channel, payload);
  };
  wc.once('did-finish-load', () => {
    ready = true;
    if (pendingSpec) send('confirm-card-render', pendingSpec);
    send('confirm-card-arm', pendingArm);
  });
  wc.loadFile(path.join(__dirname, 'host-ops', 'confirm-card.html'));
  let attached = false;
  const onTheme = () => send('confirm-card-theme', nativeTheme.shouldUseDarkColors);
  nativeTheme.on('updated', onTheme);
  return {
    render(spec) {
      pendingSpec = {
        title: spec.title,
        message: spec.message,
        buttons: spec.buttons,
        decisions: spec.decisions,
        card: spec.card || null,
        dark: nativeTheme.shouldUseDarkColors,
      };
      if (ready) send('confirm-card-render', pendingSpec);
    },
    setBounds(bounds) {
      const win = mainPortalWindow();
      if (!win) return;
      // Re-adding keeps the card on top of the browser tab views.
      win.contentView.addChildView(view);
      attached = true;
      view.setBounds(bounds);
      view.setVisible(true);
    },
    hide() {
      view.setVisible(false);
    },
    arm(on) {
      pendingArm = on === true;
      if (ready) send('confirm-card-arm', pendingArm);
    },
    destroy() {
      nativeTheme.removeListener('updated', onTheme);
      confirmCards.delete(wc.id);
      const win = mainPortalWindow();
      if (attached && win) {
        try {
          win.contentView.removeChildView(view);
        } catch (_) {
          // already detached
        }
      }
      if (!wc.isDestroyed()) wc.close();
    },
  };
}

/** Confirmations as cards in the Lasco AI chat (drawn by Desktop); native dialog when the chat cannot host them. */
function ensureInlineConfirm(fallback) {
  if (!hostOpsInlineConfirm) {
    hostOpsInlineConfirm = createInlineConfirm({
      fallback,
      createCard: createConfirmCardView,
      notifyPortal: (event) => {
        scheduleTrayRefresh();
        const win = mainPortalWindow();
        if (!win || win.webContents.isDestroyed()) return false;
        let origin = null;
        try {
          origin = urlOrigin(win.webContents.getURL());
        } catch (_) {
          origin = null;
        }
        // Only the portal hosts the card; an error page or another origin gets the native dialog.
        if (origin !== PORTAL_ORIGIN || win.isMinimized() || !win.isVisible()) return false;
        win.webContents.send('host-ops-confirm', event);
        return true;
      },
      getContentSize: () => {
        const win = mainPortalWindow();
        if (!win || win.isMinimized() || !win.isVisible()) return null;
        const [contentWidth, contentHeight] = win.getContentSize();
        return { contentWidth, contentHeight };
      },
    });
  }
  return hostOpsInlineConfirm;
}

/** Réglages vus par le portail (profil > « Cet ordinateur ») : l'activation passe par un dialogue natif. */
function ensureHostOpsWebSettings() {
  ensureHostOps();
  if (!hostOpsWebSettings) {
    hostOpsWebSettings = createHostOpsWebSettings({
      store: hostOpsStore,
      openSettings: () => openHostOpsSettings(),
      confirmEnable: async (request) => {
        const options = buildEnableDialog(request);
        const win = mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : null;
        if (win) win.focus();
        const res = win ? await showLascoPrompt(win, options) : await showLascoPrompt(options);
        return res.response === 1;
      },
    });
  }
  return hostOpsWebSettings;
}

/**
 * Lasco Code workspace (IDE page of the portal): local git projects, files, git, terminals.
 * Shared core (git runner, project list, file operations) used by the IDE and by agent operations.
 */
let codeCore = null;
let codeWorkspaceService = null;

function ensureCodeCore() {
  if (!codeCore) {
    const getEnv = () => getLoginEnv();
    const git = createGitRunner({ getEnv });
    codeCore = {
      getEnv,
      git,
      projects: createProjectStore(path.join(app.getPath('userData'), 'code-projects.json')),
      files: createFileOps({ git, trashItem: (p) => shell.trashItem(p) }),
      terminals: createTerminalManager({ getEnv }),
      watchers: createWatcherManager(),
    };
  }
  return codeCore;
}

function ensureCodeWorkspace() {
  if (!codeWorkspaceService) {
    const core = ensureCodeCore();
    const parent = () => (mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : null);
    codeWorkspaceService = createCodeWorkspaceService({
      ...core,
      pickFolder: async ({ title, buttonLabel }) => {
        const options = { title, buttonLabel, properties: ['openDirectory', 'createDirectory'] };
        const win = parent();
        const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
        return res.canceled || !res.filePaths.length ? null : res.filePaths[0];
      },
      confirmInitRepository: async (dir) => {
        const options = {
          type: 'question',
          title: 'Lasco',
          message: 'Ce dossier n’est pas un dépôt git',
          detail: `${dir}\n\nLasco Code travaille sur des dépôts git (modifications, diff, branches). Initialiser un dépôt git dans ce dossier ?`,
          buttons: ['Annuler', 'Initialiser un dépôt git'],
          defaultId: 1,
          cancelId: 0,
          primaryId: 1,
          icon: 'code',
          noLink: true,
        };
        const win = parent();
        const res = win ? await showLascoPrompt(win, options) : await showLascoPrompt(options);
        return res.response === 1 ? 'init' : 'cancel';
      },
      openAgentSettings: () => openHostOpsSettings(),
      getAgentAccess: () => {
        ensureHostOps();
        return {
          enabled: hostOpsStore.isCodeEnabled(),
          hostEnabled: hostOpsStore.isEnabled(),
          shellEnabled: hostOpsStore.isShellEnabled(),
        };
      },
    });
  }
  return codeWorkspaceService;
}

function ensureHostOps() {
  if (!hostOpsService) {
    const dir = app.getPath('userData');
    const core = ensureCodeCore();
    hostOpsStore = createHostOpsStore(path.join(dir, 'host-ops.json'));
    hostOpsJournal = createJournal(path.join(dir, 'host-ops-journal.json'));
    hostOpsService = createHostOpsService({
      store: hostOpsStore,
      journal: hostOpsJournal,
      codeAgent: createCodeAgentOps({ projects: core.projects, files: core.files, git: core.git }),
      confirm: ensureInlineConfirm(
        createConfirm(
          (...args) => showLascoPrompt(...args),
          () => {
            const win = mainPortalWindow();
            // A sheet on a hidden window (Lasco in the background) would never be seen: free-standing dialog.
            if (win && win.isVisible() && !win.isMinimized()) return win;
            if (process.platform === 'darwin' && app.dock) app.dock.bounce('informational');
            return null;
          }
        )
      ).confirm,
    });
  }
  return hostOpsService;
}

/** Profil > « Cet ordinateur », cartes de confirmation : réglages ouverts sur cette section. */
function openHostOpsSettings() {
  openSettings('computer');
}

/**
 * Réglages : modale dessinée par Desktop au-dessus de la fenêtre principale (vue `file:` séparée,
 * jamais accessible au portail ; règles et journal restent hors de la page). Sans fenêtre
 * principale : petite fenêtre dédiée avec la même page.
 */
let settingsSurface = null;

function settingsWebContents() {
  if (!settingsSurface) return null;
  const wc = settingsSurface.webContents;
  return wc && !wc.isDestroyed() ? wc : null;
}

function closeSettings() {
  resumeGlobalShortcuts();
  const surface = settingsSurface;
  if (!surface) return;
  settingsSurface = null;
  surface.dispose();
  const win = mainPortalWindow();
  if (win && !win.webContents.isDestroyed()) win.webContents.focus();
}

/** Réglages > Autorisations des sites : libellés, réglages par défaut, sites retenus. */
/** Autorisations du profil de la fenêtre principale (docs/browser-profiles.md). */
function activeSitePermissions() {
  return getBrowserProfileRegistry().storesFor(mainWindowBrowserContext()).sitePermissions;
}

function sitePermissionsSettingsState() {
  const store = activeSitePermissions();
  return {
    names: PERMISSION_NAMES,
    defaults: store.listDefaults(),
    sites: store.listSites(),
  };
}

/** Réglages > Bloqueur de pubs (docs/adblock.md). */
function adblockSettingsState() {
  const adblock = sharedAdblock();
  return {
    enabled: adblock.settings.isEnabled(),
    updatedAt: adblock.loader.getFetchedAt() || null,
    sites: adblock.settings.listSites(),
  };
}

/** Sections des Réglages qu'une page du portail peut demander (`appSettings.open`). */
const APP_SETTINGS_SECTIONS = new Set(['general', 'search', 'downloads', 'memory', 'drive', 'sites', 'adblock', 'updates']);

function openSettings(section = 'general') {
  // VM mode: settings are forced, the shell lists them (« Gérée par Lasco »).
  if (VM_MODE) return;
  const existing = settingsWebContents();
  if (existing) {
    existing.send('settings-modal-show', section);
    if (settingsSurface.window) settingsSurface.window.focus();
    existing.focus();
    return;
  }
  if (!NO_AGENTS) ensureHostOps();
  const webPreferences = {
    preload: path.join(__dirname, 'settings', 'settings-preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
  };
  const query = { section, agents: NO_AGENTS ? '0' : '1' };
  const win = mainPortalWindow();
  if (win && !win.isMinimized() && win.isVisible()) {
    const view = new WebContentsView({ webPreferences });
    view.setBackgroundColor('#00000000');
    const fit = () => {
      if (win.isDestroyed()) return;
      const [width, height] = win.getContentSize();
      view.setBounds({ x: 0, y: 0, width, height });
    };
    win.contentView.addChildView(view);
    fit();
    win.on('resize', fit);
    const onClosed = () => closeSettings();
    win.once('closed', onClosed);
    settingsSurface = {
      webContents: view.webContents,
      window: null,
      dispose() {
        if (!win.isDestroyed()) {
          win.removeListener('resize', fit);
          win.removeListener('closed', onClosed);
          try {
            win.contentView.removeChildView(view);
          } catch (_) {
            // already detached
          }
        }
        if (!view.webContents.isDestroyed()) view.webContents.close();
      },
    };
  } else {
    const standalone = new BrowserWindow({
      width: 880,
      height: 620,
      minWidth: 640,
      minHeight: 420,
      title: 'Réglages',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
      webPreferences,
    });
    query.standalone = '1';
    standalone.on('closed', () => {
      resumeGlobalShortcuts();
      if (settingsSurface && settingsSurface.window === standalone) settingsSurface = null;
    });
    settingsSurface = {
      webContents: standalone.webContents,
      window: standalone,
      dispose() {
        if (!standalone.isDestroyed()) standalone.close();
      },
    };
  }
  const wc = settingsSurface.webContents;
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.once('did-finish-load', () => {
    if (!wc.isDestroyed()) wc.focus();
  });
  wc.loadFile(path.join(__dirname, 'settings', 'settings.html'), { query });
}

const CHROME_WEB_STORE_THEMES_URL = 'https://chromewebstore.google.com/category/themes';

/** Réglages > Apparence : thèmes du profil de la fenêtre principale, sans les grandes images. */
function browserThemesStateForSettings() {
  if (VM_MODE) return null;
  try {
    const wiring = getExtensionsWiring();
    const state = wiring.themes.getState(wiring.mainProfileId());
    return { choice: state.choice, installed: state.installed, recent: state.recent };
  } catch (error) {
    console.warn('[themes] settings state failed:', error && error.message);
    return null;
  }
}

// --- À propos de Lasco : modale de Desktop (src/about), à la place du panneau natif de macOS ---
let aboutSurface = null;

function aboutWebContents() {
  if (!aboutSurface) return null;
  const wc = aboutSurface.webContents;
  return wc && !wc.isDestroyed() ? wc : null;
}

function closeAbout() {
  const surface = aboutSurface;
  if (!surface) return;
  aboutSurface = null;
  surface.dispose();
  const settingsWc = settingsWebContents();
  if (settingsWc) {
    settingsWc.focus();
    return;
  }
  const win = mainPortalWindow();
  if (win && !win.webContents.isDestroyed()) win.webContents.focus();
}

function aboutInfo() {
  let builtAt = null;
  try {
    builtAt = fs.statSync(app.getAppPath()).mtime;
  } catch (_) {
    // date de compilation inconnue : la ligne n'est pas affichée
  }
  return buildAboutInfo({
    name: app.getName() || 'Lasco',
    version: app.getVersion(),
    builtAt,
    arch: process.arch,
    platform: process.platform,
    osVersion: typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : '',
    versions: process.versions,
  });
}

function openAbout() {
  const existing = aboutWebContents();
  if (existing) {
    if (aboutSurface.window) aboutSurface.window.focus();
    existing.focus();
    return;
  }
  const webPreferences = {
    preload: path.join(__dirname, 'about', 'about-preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
  };
  const query = {};
  const win = mainPortalWindow();
  if (win && !win.isMinimized() && win.isVisible()) {
    const view = new WebContentsView({ webPreferences });
    view.setBackgroundColor('#00000000');
    const fit = () => {
      if (win.isDestroyed()) return;
      const [width, height] = win.getContentSize();
      view.setBounds({ x: 0, y: 0, width, height });
    };
    // Ajoutée en dernier : au-dessus des Réglages s'ils sont ouverts.
    win.contentView.addChildView(view);
    fit();
    win.on('resize', fit);
    const onClosed = () => closeAbout();
    win.once('closed', onClosed);
    aboutSurface = {
      webContents: view.webContents,
      window: null,
      dispose() {
        if (!win.isDestroyed()) {
          win.removeListener('resize', fit);
          win.removeListener('closed', onClosed);
          try {
            win.contentView.removeChildView(view);
          } catch (_) {
            // already detached
          }
        }
        if (!view.webContents.isDestroyed()) view.webContents.close();
      },
    };
  } else {
    const standalone = new BrowserWindow({
      width: 420,
      height: 460,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: 'À propos de Lasco',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
      webPreferences,
    });
    query.standalone = '1';
    standalone.on('closed', () => {
      if (aboutSurface && aboutSurface.window === standalone) aboutSurface = null;
    });
    aboutSurface = {
      webContents: standalone.webContents,
      window: standalone,
      dispose() {
        if (!standalone.isDestroyed()) standalone.close();
      },
    };
  }
  const wc = aboutSurface.webContents;
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.once('did-finish-load', () => {
    if (!wc.isDestroyed()) wc.focus();
  });
  wc.loadFile(path.join(__dirname, 'about', 'about.html'), { query });
}

function refreshSettings() {
  const wc = settingsWebContents();
  if (wc) wc.send('settings-modal-refresh');
}

function getSettings() {
  const settings = getSettingsStore().get();
  return VM_MODE ? applyVmSettings(settings, { downloadsDirectory: app.getPath('downloads') }) : settings;
}

/**
 * Route a Lasco link (lasco:// or portal URL) to the portal when "open links in app" is on.
 * Lasco AI paths (`/ai/**`, `/dashboard`, old chat) are included: the page focuses the column
 * instead of adding a tab. The shell never creates that tab itself.
 */
function routePortalLinkInApp(urlString) {
  // VM mode: no portal in the window, a portal link is an ordinary web page of the tab.
  if (VM_MODE || !getSettings().openLinksInApp) return false;
  const target = extractPortalTarget(urlString, isPortalNavigationUrl);
  const win = mainWindowRef;
  if (!target || !win || win.isDestroyed()) return false;
  win.webContents.send('open-portal-tab', target);
  return true;
}

function openExternalAsBrowserTab(urlString, targetWindow) {
  const safe = sanitizeBrowserUrl(urlString);
  if (!safe) return false;
  const win = targetWindow && portalWindows.has(targetWindow.id) ? targetWindow : mainWindowRef;
  if (!win || win.isDestroyed()) return false;
  win.webContents.send('browser-tab-open-request', buildBrowserOpenRequest(safe));
  return true;
}

function buildUpdateSnapshot() {
  return {
    ...updateState
  };
}

function setUpdateState(partialState) {
  Object.assign(updateState, partialState);
  refreshSettings();
  const snapshot = buildUpdateSnapshot();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('update-status-changed', snapshot);
    }
  }
}

/**
 * Mise à jour imposée (docs/updates.md) : une version téléchargée s'installe toute seule, après un préavis
 * d'une minute, dès qu'aucun agent, harnais ou confirmation n'est en cours (au plus 2 h d'attente).
 */
let forcedUpdate = null;
function getForcedUpdateScheduler() {
  if (!forcedUpdate) {
    forcedUpdate = createForcedUpdateScheduler({
      isBusy: () => {
        try {
          return mainWindowNeedsFullPace(buildTrayView(traySources()));
        } catch (_) {
          return false;
        }
      },
      install: () => quitAndInstallUpdate(),
      // Sous la version minimale (faille critique) : 10 min d'attente au plus au lieu de 2 h.
      maxDeferMs: () => getSecurityFloor().maxDeferMs(FORCED_UPDATE_MAX_DEFER_MS),
      notify: ({ version }) => {
        try {
          if (!Notification.isSupported()) return;
          new Notification({
            title: getSecurityFloor().required() ? 'Mise à jour de sécurité de Lasco' : 'Mise à jour de Lasco',
            body: version
              ? `Lasco ${version} s'installe dans une minute : l'application va redémarrer.`
              : "Une nouvelle version s'installe dans une minute : l'application va redémarrer.",
            silent: true,
          }).show();
        } catch (_) {
          // notification indisponible : l'installation a lieu quand même
        }
      },
    });
  }
  return forcedUpdate;
}

async function promptRestartForUpdate(info) {
  getForcedUpdateScheduler().onDownloaded(info);
}

/**
 * quitAndInstall closes the windows before `before-quit`: say first that Lasco really quits,
 * otherwise the main window would only hide (background mode) and the update would never install.
 */
function quitAndInstallUpdate() {
  // Épreuve en cours (docs/exam-mode.md) : pas de redémarrage ; la mise à jour attend la fin de l'épreuve.
  if (examModeController && examModeController.isActive()) return;
  isQuitting = true;
  autoUpdater.quitAndInstall(false, true);
}

function isUpdaterEnabled() {
  return app.isPackaged;
}

async function checkForUpdates() {
  if (!isUpdaterEnabled()) return;
  await refreshSecurityFloor();
  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    reportUpdaterError(error, 'Update check failed.');
  }
  maybePromptManualSecurityUpdate();
}

/** Version minimale imposée après une faille critique (docs/security.md). */
let securityFloor = null;
let securityCheckIntervalId = null;
function getSecurityFloor() {
  if (!securityFloor) securityFloor = createSecurityFloor({ currentVersion: app.getVersion() });
  return securityFloor;
}

async function refreshSecurityFloor() {
  const { net } = require('electron');
  const next = await fetchMinimumVersion({ fetchImpl: (url, init) => net.fetch(url, init) });
  const floor = getSecurityFloor();
  const wasRequired = floor.required();
  floor.update(next);
  if (floor.required() && !wasRequired) {
    console.warn(`[security] Lasco ${app.getVersion()} est sous la version minimale ${floor.floor().minimumVersion}`);
    // Vérifier plus souvent tant que la version corrigée n'est pas installée.
    if (!securityCheckIntervalId) {
      securityCheckIntervalId = setInterval(() => void checkForUpdates(), SECURITY_CHECK_INTERVAL_MS);
      if (typeof securityCheckIntervalId.unref === 'function') securityCheckIntervalId.unref();
    }
  }
}

/** Mise à jour automatique qui n'aboutit pas sous le plancher : proposer le téléchargement, une fois. */
function maybePromptManualSecurityUpdate() {
  const floor = getSecurityFloor();
  if (!floor.shouldPromptManualUpdate({ updateDownloaded: updateState.status === 'downloaded' })) return;
  const parent = mainPortalWindow();
  const options = {
    type: 'warning',
    buttons: ['Télécharger Lasco', 'Plus tard'],
    defaultId: 0,
    cancelId: 1,
    primaryId: 0,
    message: 'Mettez Lasco à jour',
    detail: `Cette version (${app.getVersion()}) a une faille de sécurité corrigée dans Lasco ${floor.floor().minimumVersion}, et la mise à jour automatique n'a pas abouti.${floor.floor().reason ? `\n\n${floor.floor().reason}` : ''}`,
  };
  const shown = parent && !parent.isDestroyed() ? showLascoPrompt(parent, options) : showLascoPrompt(options);
  void shown
    .then(({ response }) => {
      if (response === 0) void shell.openExternal('https://github.com/programisto-labs/internal-portal-desktop/releases/latest');
    })
    .catch(() => undefined);
}

/**
 * A release whose files for this platform are not published (yet) is not a failed update:
 * the jobs of a release finish one after the other, and a failed job publishes only part of it.
 * Stay on the current version without telling the user anything went wrong.
 */
function isUpdateNotPublishedError(error) {
  return error?.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND';
}

function reportUpdaterError(error, fallbackMessage) {
  if (isUpdateNotPublishedError(error)) {
    console.warn('[auto-update] release not published for this platform yet:', error?.message);
    setUpdateState({ status: 'idle', error: null });
    return;
  }
  setUpdateState({
    status: 'error',
    error: error?.message || fallbackMessage
  });
}

function setupAutoUpdater() {
  if (!isUpdaterEnabled()) {
    setUpdateState({
      status: 'disabled'
    });
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    setUpdateState({
      status: 'checking',
      error: null
    });
  });

  autoUpdater.on('update-available', (info) => {
    setUpdateState({
      status: 'downloading',
      availableVersion: info?.version || null,
      error: null
    });
  });

  autoUpdater.on('download-progress', (progress) => {
    setUpdateState({
      status: 'downloading',
      progressPercent: Number(progress?.percent || 0)
    });
  });

  autoUpdater.on('update-not-available', () => {
    setUpdateState({
      status: 'idle',
      availableVersion: null,
      downloadedVersion: null,
      progressPercent: 0,
      error: null
    });
  });

  autoUpdater.on('update-downloaded', async (info) => {
    setUpdateState({
      status: 'downloaded',
      downloadedVersion: info?.version || null,
      progressPercent: 100,
      error: null
    });

    try {
      await promptRestartForUpdate(info);
    } catch (error) {
      setUpdateState({
        status: 'error',
        error: error?.message || 'Could not display update prompt.'
      });
    }
  });

  autoUpdater.on('error', (error) => {
    reportUpdaterError(error, 'Auto-update failed.');
  });

  void checkForUpdates();
  updateCheckIntervalId = setInterval(() => {
    void checkForUpdates();
  }, UPDATE_CHECK_INTERVAL_MS);
}

/**
 * Prefer the bundled TanStack client. A missing or explicitly incompatible bundle
 * keeps the remote portal (auto-update still replaces the whole app, front included).
 */
async function activateBundledFront() {
  if (VM_MODE) return;
  try {
    const runtime = bundledFront.createRuntime({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      projectRoot: path.join(__dirname, '..'),
      isDev,
      env: process.env,
      fetchImpl: (url, init) => net.fetch(url, init),
    });
    const decision = await runtime.decide();
    if (decision.mode !== 'bundled') {
      console.log(`[bundled-front] remote portal (${decision.reason})`);
      return;
    }
    runtime.install(session.fromPartition('persist:portal'));
    bundledRuntime = runtime;
    PORTAL_URL = `${bundledFront.APP_ORIGIN}/`;
    PORTAL_ORIGIN = bundledFront.APP_ORIGIN;
    console.log(`[bundled-front] ${decision.reason} sha=${runtime.manifest.sha} compat=${runtime.manifest.compat} api=${runtime.apiBase}`);
  } catch (error) {
    console.error('[bundled-front] disabled:', error && error.message ? error.message : error);
  }
}

function checkPortalReachable() {
  // The shell is on disk. An unreachable API must not replace it with the error page.
  if (bundledRuntime) return Promise.resolve(true);
  return new Promise((resolve) => {
    const url = new URL(PORTAL_URL);
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(PORTAL_URL, { timeout: 10000 }, (res) => {
      resolve(res.statusCode < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

/** Lasco app icon (same assets as web: lasco-favicon.png). */
const APP_ICON = path.join(__dirname, '..', 'build', 'icon.png');

function getIconPath() {
  return APP_ICON;
}

function setIconSafe(winOrDock, iconPath) {
  try {
    winOrDock.setIcon(iconPath);
  } catch (_) {
    // ignore icon errors (e.g. missing file in packaged app)
  }
}

/**
 * Partage d'écran des appels du portail (fenêtre principale et fenêtre d'appel, même session) : même sélecteur
 * et mêmes règles que les onglets web, pour une page du portail seulement (docs/screen-sharing.md).
 */
/**
 * Appel du portail en cours (docs/agent-call-window.md, « Pendant un appel ») : fenêtre principale à plein rythme
 * pendant l'appel ; fenêtre d'appel exclue des captures pendant un partage d'écran (pas d'effet miroir).
 */
let portalCallActive = false;
const portalCallMonitor = createPortalCallMonitor({
  onChange: ({ inCall, sharing }) => {
    portalCallActive = inCall;
    syncMainWindowPace();
    for (const child of portalCallMonitor.callWindows()) protectCallWindow(child, sharing);
  },
});

function protectCallWindow(child, enabled) {
  try {
    if (!child.isDestroyed()) child.setContentProtection(Boolean(enabled));
  } catch (_) {
    // plateforme sans protection du contenu
  }
}

function installPortalScreenShare(isExamContents) {
  const portalSession = session.fromPartition('persist:portal');
  const contentsOf = (request) => {
    try {
      return request && request.frame ? webContents.fromFrame(request.frame) : null;
    } catch (_) {
      return null;
    }
  };
  installScreenShare(portalSession, {
    allowRequest: (request) => {
      if (!isPortalNavigationUrl(request.securityOrigin)) return false;
      const wc = contentsOf(request);
      return !(wc && isExamContents(wc));
    },
    pickSource: (request) => {
      const wc = contentsOf(request);
      // Sélecteur au-dessus de la fenêtre qui demande (la fenêtre d'appel flotte au-dessus de la principale).
      const owner = wc ? BrowserWindow.fromWebContents(wc) : null;
      let site = '';
      try {
        site = new URL(request.securityOrigin).host;
      } catch (_) {
        site = '';
      }
      return openScreenSharePicker({
        site,
        audioAvailable: process.platform === 'win32' && Boolean(request.audioRequested),
        parentWindow: owner && !owner.isDestroyed() ? owner : mainWindowRef,
        locale: app.getLocale(),
      });
    },
    findSource: findScreenShareSource,
    onCaptureStarted: (wc) => portalCallMonitor.captureStarted(wc),
  });
}

/** URLs that should load inside the app (same logic as window open allowlist). */
function isPortalNavigationUrl(urlString) {
  try {
    const u = new URL(urlString);
    if (sameOrigin(u, PORTAL_URL)) {
      return true;
    }
    if (isDev && u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) {
      return true;
    }
    if (u.protocol === 'https:') {
      const host = u.hostname;
      return (
        host === 'my.programisto.fr' ||
        host === 'programisto.fr' ||
        host.endsWith('.programisto.fr') ||
        host === 'app.lascoapp.com' ||
        host.endsWith('.lascoapp.com')
      );
    }
    return false;
  } catch (_) {
    return false;
  }
}

/** Microsoft / Google OAuth must stay in-app so redirect_uri + cookies match Electron. */
function isOAuthProviderNavigationUrl(urlString) {
  try {
    const u = new URL(urlString);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'login.microsoftonline.com' ||
      host.endsWith('.microsoftonline.com') ||
      host === 'login.live.com' ||
      host === 'account.live.com' ||
      host === 'accounts.google.com' ||
      host === 'oauth2.googleapis.com'
    );
  } catch (_) {
    return false;
  }
}

/** OAuth authorize redirects live on the API host (not the portal origin). */
function isApiHostNavigationUrl(urlString) {
  try {
    const u = new URL(urlString);
    const host = u.hostname.toLowerCase();
    if (host === 'api.lascoapp.com' || host === 'api.programisto.fr') return true;
    if (host.startsWith('api.') && (host.endsWith('.lascoapp.com') || host.endsWith('.programisto.fr'))) {
      return true;
    }
    if (isDev && (host === 'localhost' || host === '127.0.0.1')) return true;
    return false;
  } catch (_) {
    return false;
  }
}

function shouldNavigateInApp(urlString) {
  return (
    isPortalNavigationUrl(urlString) ||
    isOAuthProviderNavigationUrl(urlString) ||
    isApiHostNavigationUrl(urlString)
  );
}

function openUrlInDefaultBrowser(urlString) {
  try {
    const u = new URL(urlString);
    // http(s), ou lien vers une application (mailto:, zoommtg:…). Jamais file:, smb:, réglages du
    // système… (docs/security.md) : un lien du portail ne lance pas un programme ni ne monte un partage.
    if (u.protocol !== 'http:' && u.protocol !== 'https:' && !parseExternalAppUrl(urlString)) {
      console.warn(`[security] lien ${u.protocol} non ouvert`);
      return;
    }
    void shell.openExternal(urlString);
  } catch (_) {
    // ignore invalid URLs
  }
}

function buildLascoDesktopUserAgent(baseUserAgent) {
  return (
    baseUserAgent +
    ' LascoDesktop/' +
    app.getVersion() +
    ' lasco-desktop/' +
    app.getVersion() +
    (NO_AGENTS ? ' LascoNoAgents/1' : '') +
    (VM_MODE ? ` ${VM_USER_AGENT_TOKEN}` : '')
  );
}

function getBrowserHistoryStore() {
  if (!browserHistoryStore) {
    browserHistoryStore = createHistoryStore({ filePath: path.join(app.getPath('userData'), 'browser-history.json') });
  }
  return browserHistoryStore;
}

/**
 * Profils de navigation (docs/browser-profiles.md) : une session par (compte, profil, workspace), des fichiers
 * par (compte, profil). Sans contexte posé par le portail (ancien portail, mode VM), la session d'avant.
 */
let browserProfileRegistry = null;
function getBrowserProfileRegistry() {
  if (!browserProfileRegistry) {
    browserProfileRegistry = createBrowserProfileRegistry({
      fromPartition: (partition) => session.fromPartition(partition),
      legacy: {
        history: getBrowserHistoryStore,
        sitePermissions: sharedSitePermissions,
        externalAppPermissions: sharedExternalAppPermissions,
      },
      createHistoryStore,
      createSitePermissionStore,
      createExternalAppPermissionStore,
      migrated: createMigratedPartitionsStore({
        filePath: path.join(app.getPath('userData'), 'browser-profiles', 'migration.json'),
      }),
      attachDownloads: (ses, meta) => getDownloadService().attach(ses, 'web', meta),
      log: (line) => console.log(line),
    });
  }
  return browserProfileRegistry;
}

/**
 * Profil retiré dans le portail : cookies, cache et stockage de ses sessions vidés, fichiers du profil
 * supprimés. Jamais le profil par défaut, jamais un profil affiché par une fenêtre.
 */
async function forgetBrowserProfile({ owner, profileId }) {
  const ctx = resolveBrowserContext({ owner, profileId, workspace: 'x' }, { userDataDir: app.getPath('userData') });
  if (!ctx || ctx.isDefault || ctx.profileId !== profileId) return { ok: false, error: 'invalid-profile' };
  for (const entry of portalWindows.values()) {
    if (entry.browserContext && entry.browserContext.profileKey === ctx.profileKey) return { ok: false, error: 'in-use' };
  }
  const prefix = `bp-${ctx.owner}-${ctx.profileId}-`;
  let names = [];
  try {
    names = fs.readdirSync(path.join(app.getPath('userData'), 'Partitions')).filter((name) => name.startsWith(prefix));
  } catch (_) {
    // Aucune session sur le disque.
  }
  for (const name of names) {
    const ses = session.fromPartition(`persist:${name}`);
    await ses.clearStorageData().catch(() => undefined);
    await ses.clearCache().catch(() => undefined);
  }
  if (ctx.dataDir) fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  return { ok: true, cleared: names.length };
}

/** Contexte web de la fenêtre principale : Réglages (autorisations) et import y écrivent. */
function mainWindowBrowserContext() {
  const win = mainPortalWindow();
  const entry = win ? portalWindowEntry(win) : null;
  return entry ? entry.browserContext || null : null;
}

/**
 * Téléchargements des onglets web et des pages du portail (docs/downloads.md). Un seul service
 * pour toutes les fenêtres ; chaque fenêtre du portail reçoit les changements.
 */
let downloadService = null;

/** Dossier des téléchargements : celui des Réglages s'il existe encore, sinon celui du système. */
function downloadsDirectory() {
  const chosen = getSettings().downloadsDirectory;
  if (chosen) {
    try {
      if (fs.statSync(chosen).isDirectory()) return chosen;
    } catch (_) {
      // Dossier déplacé ou disque débranché : dossier du système.
    }
  }
  return app.getPath('downloads');
}

function getDownloadService() {
  if (downloadService) return downloadService;
  downloadService = createDownloadService({
    store: createDownloadsStore({ filePath: path.join(app.getPath('userData'), 'downloads.json') }),
    getDirectory: downloadsDirectory,
    shouldAsk: () => getSettings().downloadsAskWhere === true,
    fileExists: (p) => {
      try {
        return fs.statSync(p).isFile();
      } catch (_) {
        return false;
      }
    },
    ensureDir: (dir) => {
      try {
        fs.mkdirSync(dir, { recursive: true });
        return true;
      } catch (_) {
        return false;
      }
    },
    openPath: (p) => void shell.openPath(p),
    showItemInFolder: (p) => shell.showItemInFolder(p),
    openFolder: (p) => void shell.openPath(p),
    emit: (event) => {
      for (const entry of portalWindows.values()) {
        if (!entry.win.isDestroyed()) entry.win.webContents.send('downloads-changed', event);
      }
    },
    // Nouvel essai dans la session d'origine (profil et workspace, docs/browser-profiles.md).
    getSession: (source, rec) =>
      session.fromPartition(source === 'portal' ? 'persist:portal' : (rec && rec.partition) || BROWSER_PARTITION),
    onFinished: (p) => {
      if (process.platform === 'darwin' && app.dock) app.dock.downloadFinished(p);
    },
    setProgress: (fraction) => {
      const win = mainPortalWindow();
      if (win && !win.isDestroyed()) win.setProgressBar(fraction);
    },
    // Fichier d'un site signalé (docs/safe-browsing.md) : jamais écrit, « Conserver quand même ».
    assessDanger: ({ urls, pageUrl }) => assessDownloadDanger(getSafeBrowsing(), [...urls, pageUrl]),
    // Onglet ouvert seulement pour ce fichier : fermé, comme Chrome (plus d'onglet vide).
    onStarted: ({ webContents, source }) => {
      if (source !== 'web' || !webContents) return;
      for (const entry of portalWindows.values()) {
        if (entry.tabManager && entry.tabManager.closeIfBlankAfterDownload(webContents)) return;
      }
    },
  });
  return downloadService;
}

/**
 * Protection contre les sites dangereux (docs/safe-browsing.md) : une base de préfixes pour toutes
 * les fenêtres, mise à jour en arrière-plan. Réglages > Général > Sécurité (activée par défaut).
 */
let safeBrowsing = null;

function getSafeBrowsing() {
  if (safeBrowsing) return safeBrowsing;
  const { net } = require('electron');
  const endpoint = resolveEndpoint({ portalOrigin: PORTAL_ORIGIN });
  safeBrowsing = createSafeBrowsingService({
    transport: createSafeBrowsingTransport({
      fetch: (url, init) => net.fetch(url, init),
      endpoint,
      clientVersion: app.getVersion(),
    }),
    storage: createFileStorage({ fs, filePath: path.join(app.getPath('userData'), 'safe-browsing.json') }),
    isEnabled: () => getSettings().safeBrowsingEnabled !== false,
  });
  return safeBrowsing;
}

/** Réglage de la veille lu par le portail (même délai pour ses pages), docs/tab-sleep.md. */
const TAB_SLEEP_CHANNEL = 'browser-tab-sleep-changed';

function tabSleepSnapshot() {
  const settings = getSettings();
  const delayMs = VM_MODE ? 0 : resolveTabSleepDelayMs(settings);
  return {
    delayMs,
    minutes: settings.tabSleepMinutes,
    neverSites: settings.tabSleepNeverSites || [],
    // Onglets gardés actifs en arrière-plan (0 = sans limite), épinglés mis en veille ou non (docs/many-tabs-perf.md).
    maxLive: VM_MODE ? 0 : settings.tabSleepMaxLive,
    sleepPinned: settings.tabSleepPinned === true,
  };
}

/** Relevé agrégé de la mémoire et du CPU (docs/many-tabs-perf.md) : totaux seulement, aucune adresse. */
function perfSnapshot() {
  let webLive = 0;
  let webSleeping = 0;
  for (const entry of portalWindows.values()) {
    if (!entry.tabManager) continue;
    webLive += entry.tabManager.tabIds().length;
    webSleeping += entry.tabManager.sleepingTabIds().length;
  }
  return summarizeAppMetrics(app.getAppMetrics(), { webLive, webSleeping });
}

function broadcastTabSleepSettings() {
  const snapshot = tabSleepSnapshot();
  for (const entry of portalWindows.values()) {
    if (!entry.win.isDestroyed()) entry.win.webContents.send(TAB_SLEEP_CHANNEL, snapshot);
  }
}

/** Moteurs de recherche du navigateur, communs à toutes les fenêtres (docs/search-engines.md). */
let searchEngineStore = null;
const SEARCH_ENGINES_CHANNEL = 'browser-search-engines-changed';

function getSearchEngineStore() {
  if (!searchEngineStore) {
    searchEngineStore = createSearchEngineStore({ filePath: path.join(app.getPath('userData'), 'search-engines.json') });
    // Moteur par défaut changé dans les Réglages, site repéré : chaque fenêtre du portail suit.
    searchEngineStore.subscribe(() => {
      const snapshot = searchEngineStore.snapshot();
      for (const entry of portalWindows.values()) {
        if (!entry.win.isDestroyed()) entry.win.webContents.send(SEARCH_ENGINES_CHANNEL, snapshot);
      }
      refreshSettings();
    });
  }
  return searchEngineStore;
}

/** Extensions Chrome des onglets web (docs/extensions.md). Jamais en mode VM. */
let extensionsWiring = null;

function getExtensionsWiring() {
  if (VM_MODE) return null;
  if (!extensionsWiring) {
    extensionsWiring = createExtensionsWiring({
      electron: require('electron'),
      userDataDir: app.getPath('userData'),
      chromeVersion: process.versions.chrome,
      portalWindows,
      // Pages de Lasco : jamais touchées par une extension (règles réseau, scripts de contenu).
      isProtectedUrl: (url) => isPortalNavigationUrl(url) || isApiHostNavigationUrl(url),
      protectedOrigins: () => [PORTAL_ORIGIN, 'https://api.lascoapp.com', 'https://my.programisto.fr', 'https://api.programisto.fr'],
    });
    // Un thème installé depuis le store pendant que les Réglages sont ouverts : la grille suit.
    extensionsWiring.themes.onChange(() => refreshSettings());
  }
  return extensionsWiring;
}

function portalWindowEntry(win) {
  if (!win || win.isDestroyed()) return null;
  return portalWindows.get(win.id) || null;
}

/** Native browser views of a portal window or a private window (null for any other window, e.g. Réglages). */
function tabManagerFor(win) {
  const privateEntry = privateWindowEntry(win);
  if (privateEntry) return privateEntry.tabManager;
  const entry = portalWindowEntry(win);
  if (!entry) return null;
  if (!entry.tabManager) {
    entry.tabManager = createBrowserTabManager({
      getMainWindow: () => (win.isDestroyed() ? null : win),
      // Profil et workspace de la fenêtre (docs/browser-profiles.md) : session, historique, autorisations.
      ...getBrowserProfileRegistry().managerOptions(entry.browserContext || null),
      interceptLink: routePortalLinkInApp,
      searchEngines: getSearchEngineStore(),
      safeBrowsing: getSafeBrowsing(),
      httpsFirst: getHttpsFirst(),
      // Économiseur de mémoire (docs/tab-sleep.md). Coupé en mode VM (onglets pilotés par le point de contrôle).
      getTabSleepSettings: () => (VM_MODE ? null : getSettings()),
      // Incrustation automatique (docs/picture-in-picture.md). Coupée en mode VM.
      getPictureInPictureAuto: () => !VM_MODE && getSettings().pictureInPictureAuto !== false,
      extensions: VM_MODE ? null : getExtensionsWiring().managerHooks(win),
      onCommandPalette: (target) => openShellCommandPalette(target || win),
      isPortalDocument: isPortalNavigationUrl,
      onOpenSettings: VM_MODE ? null : () => openSettings('general'),
    });
  }
  return entry.tabManager;
}

function destroyAllBrowserViews() {
  for (const entry of portalWindows.values()) {
    if (entry.tabManager) entry.tabManager.destroyAll();
  }
  for (const entry of privateWindows.values()) {
    void entry.tabManager.destroySession();
  }
}

/**
 * Fenêtres de navigation privée (docs/private-browsing.md) : onglets web seulement, sur une session en
 * mémoire propre à chaque fenêtre et effacée à sa fermeture. Jamais dans `portalWindows` : aucun pont du
 * portail (agents, opérations sur l'ordinateur, Coffre, téléchargements listés, My Drive) ne les accepte.
 * @type {Map<number, { win: BrowserWindow, partition: string, tabManager: ReturnType<typeof createBrowserTabManager> }>}
 */
const privateWindows = new Map();

function privateWindowEntry(win) {
  if (!win || win.isDestroyed()) return null;
  return privateWindows.get(win.id) || null;
}

/** Une adresse de Lasco tapée ou ouverte dans une fenêtre privée : elle s'ouvre dans la fenêtre principale. */
function openPortalUrlFromPrivateWindow(url) {
  const target = extractPortalTarget(url, isPortalNavigationUrl);
  const existing = mainPortalWindow();
  const win = existing || showMainWindow();
  if (!win || win.isDestroyed()) return;
  if (existing) showMainWindow();
  if (target) win.webContents.send('open-portal-tab', target);
  else loadMainPortalUrl(win, url);
}

/** Téléchargements d'une fenêtre privée : enregistrés dans le dossier choisi, jamais listés ni retenus. */
function attachPrivateDownloads(ses) {
  createDownloadService({
    store: createDownloadsStore({}),
    getDirectory: downloadsDirectory,
    shouldAsk: () => getSettings().downloadsAskWhere === true,
    fileExists: (p) => {
      try {
        return fs.statSync(p).isFile();
      } catch (_) {
        return false;
      }
    },
    ensureDir: (dir) => {
      try {
        fs.mkdirSync(dir, { recursive: true });
        return true;
      } catch (_) {
        return false;
      }
    },
    openPath: (p) => void shell.openPath(p),
    showItemInFolder: (p) => shell.showItemInFolder(p),
    openFolder: (p) => void shell.openPath(p),
    emit: () => undefined,
    getSession: () => ses,
  }).attach(ses, 'web');
}

/**
 * ⌘⇧N / Ctrl+Maj+N, menu ☰ du navigateur, Fichier > Nouvelle fenêtre de navigation privée.
 * La page est la coquille de Desktop (`src/vm-shell/`, en mode privé) : jamais le portail, donc ni barre
 * latérale, ni colonne Lasco AI, ni agents, ni session Lasco.
 */
function openPrivateWindow(sourceWindow) {
  if (VM_MODE) return null;
  const source = sourceWindow && !sourceWindow.isDestroyed() ? sourceWindow : BrowserWindow.getFocusedWindow();
  const sourceBounds = source && !source.isDestroyed() ? source.getBounds() : null;
  const at = sourceBounds ? { x: sourceBounds.x, y: sourceBounds.y } : screen.getCursorScreenPoint();
  const bounds = buildNewWindowBounds({ sourceBounds, workArea: screen.getDisplayNearestPoint(at).workArea });
  const partition = newPrivatePartition(() => require('crypto').randomUUID());
  const isMac = process.platform === 'darwin';
  let iconPath = null;
  try {
    iconPath = getIconPath();
  } catch (_) {
    iconPath = null;
  }
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 640,
    minHeight: 420,
    title: 'Navigation privée — Lasco',
    show: false,
    backgroundColor: PRIVATE_WINDOW_BACKGROUND,
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 14 } }
      : { titleBarOverlay: { color: PRIVATE_WINDOW_BACKGROUND, symbolColor: '#e9e4f5', height: 40 } }),
    webPreferences: {
      preload: path.join(__dirname, 'private-window', 'private-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // La page de la coquille elle-même ne garde rien non plus.
      partition: `${partition}-shell`,
      additionalArguments: [`${APP_VERSION_ARG_PREFIX}${app.getVersion()}`, PRIVATE_WINDOW_ARG],
    },
    ...(iconPath && { icon: iconPath }),
  });
  // La coquille (fichier de Lasco) parle aux gestionnaires ; ses onglets (`partition`) restent « web ».
  ipcGate.trustSession(session.fromPartition(`${partition}-shell`));
  const winId = win.id;
  const ses = session.fromPartition(partition);
  attachPrivateDownloads(ses);
  const tabManager = createBrowserTabManager({
    getMainWindow: () => (win.isDestroyed() ? null : win),
    partition,
    privateMode: true,
    searchEngines: getSearchEngineStore(),
    // Comme Chrome : la protection vaut aussi en navigation privée (vérifications en mémoire, aucune donnée de navigation écrite).
    safeBrowsing: getSafeBrowsing(),
    // Sites sans https propres à cette fenêtre : rien ne survit à sa fermeture.
    httpsFirst: createHttpsFirst({ isEnabled: () => getSettings().httpsFirstEnabled !== false }),
    isPortalUrl: isPortalNavigationUrl,
    onPortalUrl: openPortalUrlFromPrivateWindow,
    onCommandPalette: (target) => openShellCommandPalette(target || win),
    isPortalDocument: isPortalNavigationUrl,
  });
  privateWindows.set(winId, { win, partition, tabManager });
  installWindowHistoryGestures(win);
  // La coquille ne navigue jamais : les pages s'ouvrent dans ses onglets web.
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    const safe = sanitizeBrowserUrl(url);
    if (safe && !win.isDestroyed()) win.webContents.send('browser-tab-open-request', buildBrowserOpenRequest(safe));
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    win.show();
    win.focus();
  });
  win.on('closed', () => {
    const entry = privateWindows.get(winId);
    privateWindows.delete(winId);
    if (entry) void entry.tabManager.destroySession();
    void session.fromPartition(`${partition}-shell`).clearStorageData().catch(() => undefined);
  });
  win.loadFile(path.join(__dirname, 'vm-shell', 'private.html'));
  return win;
}

/** Portal windows, focused first (used to find the window under a dropped tab). */
function portalWindowsFrontToBack() {
  const focused = BrowserWindow.getFocusedWindow();
  const list = [...portalWindows.values()].filter((e) => !e.win.isDestroyed() && !e.spare);
  list.sort((a, b) => (a.win === focused ? -1 : b.win === focused ? 1 : 0));
  return list;
}

/** Detached tab window, opened on `tab` (docs/tab-windows.md). */
function openDetachedTabWindow(tab, { point, sourceWindow } = {}) {
  const at = point || screen.getCursorScreenPoint();
  const workArea = screen.getDisplayNearestPoint(at).workArea;
  let size = null;
  if (sourceWindow && !sourceWindow.isDestroyed()) {
    const [width, height] = sourceWindow.getSize();
    size = { width, height };
  }
  const bounds = buildDetachedWindowBounds({ point, size, workArea });
  return takeSpareTabWindow(tab, { bounds }) || createWindow({ role: 'detached', initialTab: tab, bounds });
}

/**
 * « Incruster l'onglet » pour une page du portail (docs/picture-in-picture.md) : une fenêtre détachée
 * petite, toujours au premier plan, sur tous les bureaux, avec la barre de l'incrustation en bas
 * (« Revenir à l'onglet », « Fermer » : l'onglet revient dans la fenêtre principale).
 * Les onglets web, eux, passent dans la fenêtre flottante du gestionnaire d'onglets (sans rechargement).
 */
const PORTAL_FLOAT_SIZE = Object.freeze({ width: 420, height: 560 });
const PORTAL_FLOAT_MIN_SIZE = Object.freeze({ width: 320, height: 360 });
let lastPortalFloatBounds = null;

function openFloatingPortalTab(tab, { sourceWindow } = {}) {
  if (!tab || tab.kind !== 'internal') return null;
  const display = sourceWindow && !sourceWindow.isDestroyed()
    ? screen.getDisplayMatching(sourceWindow.getBounds())
    : screen.getPrimaryDisplay();
  const bounds = floatBounds(display.workArea, lastPortalFloatBounds || PORTAL_FLOAT_SIZE);
  const win = takeSpareTabWindow(tab, { bounds }) || createWindow({ role: 'detached', initialTab: tab, bounds });
  if (!win || win.isDestroyed()) return null;
  makePortalWindowFloat(win, tab);
  // La fenêtre de réserve avait la taille minimale d'une fenêtre du portail : on repose la taille voulue.
  win.setBounds(bounds);
  return win;
}

/** Onglet affiché par la fenêtre incrustée (la personne a pu naviguer) : il revient tel quel. */
function floatingPortalTabDescriptor(win, tab) {
  let href = tab.href;
  try {
    const current = new URL(win.webContents.getURL());
    if (urlOrigin(current) === PORTAL_ORIGIN && isPortalPath(current.pathname + current.search)) {
      href = current.pathname + current.search + current.hash;
    }
  } catch (_) {
    // Adresse illisible : celle de départ.
  }
  return sanitizeTabDescriptor(
    { ...tab, href, locationHref: href, title: win.webContents.getTitle() || tab.title },
    { sanitizeBrowserUrl },
  ) || tab;
}

function makePortalWindowFloat(win, tab) {
  const entry = portalWindows.get(win.id);
  if (!entry || entry.floating) return;
  win.setMinimumSize(PORTAL_FLOAT_MIN_SIZE.width, PORTAL_FLOAT_MIN_SIZE.height);
  win.setAlwaysOnTop(true, 'floating');
  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  } catch (_) {
    // Linux sans gestionnaire compatible.
  }
  win.setFullScreenable(false);
  let returned = false;
  /** L'onglet revient dans la fenêtre principale (sélectionné), la fenêtre incrustée se ferme. */
  const returnTab = ({ focus, closeWindow = true }) => {
    if (returned) return;
    returned = true;
    const target = mainPortalWindow();
    const back = floatingPortalTabDescriptor(win, tab);
    if (target && target !== win && !target.isDestroyed()) {
      if (focus) deliverTabToWindow(target, back);
      else tabAdoptQueue.deliver(target.id, back);
    }
    if (closeWindow && !win.isDestroyed()) win.close();
  };
  const bar = attachFloatBar(win, {
    onAction: (action) => {
      if (action === 'back') returnTab({ focus: true });
      else if (action === 'close') returnTab({ focus: false });
    },
  });
  bar.update({ kind: 'page', title: tab.title || '', controls: {}, texts: portalFloatTexts });
  bar.raise();
  const remember = () => {
    if (!win.isDestroyed()) lastPortalFloatBounds = win.getBounds();
  };
  win.on('moved', remember);
  win.on('resized', remember);
  win.webContents.on('page-title-updated', (_event, title) => bar.update({ title }));
  // Fermée par le bouton rouge ou ⌘W : l'onglet ne se perd pas, il revient dans la fenêtre principale.
  win.on('close', () => returnTab({ focus: false, closeWindow: false }));
  entry.floating = { bar, returnTab };
}

/** Textes de la barre d'incrustation, fournis par le portail (setPictureInPictureTexts). */
let portalFloatTexts = normalizePipTexts(null);

/**
 * Spare detached window: a hidden portal window already loaded on the new-tab page, so
 * detaching a tab only loads the tab itself, not the whole shell (docs/tab-windows.md).
 * Loaded when the page signals the intent (tab menu, tab drag), then kept once used.
 * @type {{ win: BrowserWindow, href: string } | null}
 */
let spareTabWindow = null;
let spareReplenishTimer = null;
const SPARE_REPLENISH_DELAY_MS = 3000;

function discardSpareTabWindow() {
  const spare = spareTabWindow;
  spareTabWindow = null;
  if (spare && !spare.win.isDestroyed()) spare.win.destroy();
}

function prewarmSpareTabWindow(href) {
  if (!isPortalPath(href) || !mainPortalWindow()) return false;
  if (spareTabWindow && !spareTabWindow.win.isDestroyed()) {
    if (spareTabWindow.href === href) return true;
    discardSpareTabWindow();
  }
  const win = createWindow({ role: 'detached', hidden: true, spareHref: href });
  spareTabWindow = { win, href };
  return true;
}

function scheduleSpareReplenish(href) {
  clearTimeout(spareReplenishTimer);
  spareReplenishTimer = setTimeout(() => {
    spareReplenishTimer = null;
    if (!spareTabWindow) prewarmSpareTabWindow(href);
  }, SPARE_REPLENISH_DELAY_MS);
}

/**
 * Take the spare window for a detached tab: placed at `bounds`, shown (without focus when
 * `inactive`, for a tab being dragged), tab delivered. Null when there is no usable spare.
 * `tab` null (⌘N, new window): the spare keeps its « Nouvel onglet ». `expectedHref`: only a spare
 * loaded on that path is taken.
 */
function takeSpareTabWindow(tab, { bounds, inactive = false, expectedHref = null }) {
  if (expectedHref && spareTabWindow && spareTabWindow.href !== expectedHref) return null;
  const spare = spareTabWindow;
  spareTabWindow = null;
  if (!spare || spare.win.isDestroyed()) return null;
  const { win, href } = spare;
  if (!isSpareWindowUsable({ url: win.webContents.getURL(), href, origin: PORTAL_ORIGIN })) {
    win.destroy();
    return null;
  }
  const entry = portalWindows.get(win.id);
  if (entry) entry.spare = false;
  if (bounds) win.setBounds(bounds);
  // The page replaces its untouched « Nouvel onglet » with the delivered tab.
  if (tab) tabAdoptQueue.deliver(win.id, { ...tab, replaceBlank: true });
  if (inactive) {
    win.showInactive();
  } else {
    win.show();
    win.focus();
    if (process.platform === 'darwin') win.moveTop();
  }
  scheduleSpareReplenish(href);
  return win;
}

/** Fenêtre de l'agent : conversation seule (`?lascoAgentWindow=1`), ouverte par la page. */
function isAgentWindowHref(href) {
  return typeof href === 'string' && /[?&]lascoAgentWindow=1(?:&|#|$)/.test(href);
}

/**
 * ⌘N / Ctrl+N (« Nouvelle fenêtre ») : a detached window on the portal's new-tab page `href`,
 * cascaded from `sourceWindow`. Takes the spare when it is loaded on `href` (instant), else a fresh
 * window. A spare is then prepared for the next ⌘N, as after a detach.
 */
function openNewTabWindow(href, sourceWindow) {
  if (!isPortalPath(href)) return null;
  const source = sourceWindow && !sourceWindow.isDestroyed() ? sourceWindow : null;
  const sourceBounds = source ? source.getBounds() : null;
  const at = sourceBounds ? { x: sourceBounds.x, y: sourceBounds.y } : screen.getCursorScreenPoint();
  const workArea = screen.getDisplayNearestPoint(at).workArea;
  const bounds = buildNewWindowBounds({ sourceBounds, workArea });
  // Fenêtre de l'agent (conversation seule, `?lascoAgentWindow=1`) : jamais de fenêtre de réserve, ni prise
  // ni préparée sur cette adresse (une réserve sur l'agent servirait ensuite à un onglet détaché).
  if (isAgentWindowHref(href)) {
    // Fenêtre étroite, à droite de l'écran, comme une conversation à côté de son travail.
    const width = Math.min(560, workArea.width);
    const height = Math.min(Math.max(640, Math.round(workArea.height * 0.85)), workArea.height);
    const agentBounds = {
      x: workArea.x + workArea.width - width - 24,
      y: workArea.y + Math.max(0, Math.round((workArea.height - height) / 2)),
      width,
      height,
    };
    return createWindow({ role: 'detached', startHref: href, bounds: agentBounds });
  }
  const spare = takeSpareTabWindow(null, { bounds, expectedHref: href });
  if (spare) return spare;
  const win = createWindow({ role: 'detached', startHref: href, bounds });
  scheduleSpareReplenish(href);
  return win;
}

/** Hand a tab to a portal window: it adopts it as soon as its page is ready. */
function deliverTabToWindow(win, tab) {
  tabAdoptQueue.deliver(win.id, tab);
  if (win.isMinimized()) win.restore();
  win.focus();
  if (process.platform === 'darwin') win.moveTop();
}

function loadMainPortalUrl(win, urlString) {
  if (win.isDestroyed()) return;
  win.loadURL(urlString, {
    userAgent: buildLascoDesktopUserAgent(win.webContents.getUserAgent())
  });
}

function parseLascoOpenTarget(urlString) {
  return extractPortalTarget(urlString, isPortalNavigationUrl);
}

function handleLascoDeepLink(urlString) {
  const target = parseLascoOpenTarget(urlString);
  if (!target) return;
  if (!getSettings().openLinksInApp) {
    // Option disabled: portal https links go to the system browser instead.
    if (/^https?:/i.test(urlString)) openUrlInDefaultBrowser(urlString);
    return;
  }
  const full = PORTAL_URL.replace(/\/$/, '') + target;
  const win = mainPortalWindow();
  if (win) {
    win.webContents.send('open-portal-tab', target);
    // The main window may be hidden (background mode).
    showMainWindow();
    if (process.platform === 'darwin') {
      win.moveTop();
    }
  } else {
    pendingInitialPortalFullUrl = full;
  }
}

/** Web links received before the portal could show them (cold start). */
const pendingWebUrls = createPendingWebUrls();

function flushPendingWebUrls() {
  const win = mainPortalWindow();
  if (!win || win.isDestroyed()) return;
  for (const url of pendingWebUrls.drain()) openExternalAsBrowserTab(url, win);
}

/**
 * An http(s) link handed over by the OS (Lasco is the default browser, or the
 * user chose « Ouvrir avec Lasco »). Portal links open as portal tabs, any
 * other site in a web tab. Never sent back to the default browser: Lasco may
 * be it, which would loop.
 */
/** VM mode: a web link given to Desktop (command line, second instance) opens in a web tab of the shell. */
function queueOrOpenWebUrl(urlString) {
  const win = app.isReady() ? mainPortalWindow() : null;
  if (win && !win.webContents.isLoading()) openExternalAsBrowserTab(urlString, win);
  else pendingWebUrls.push(urlString);
  if (app.isReady()) showMainWindow();
}

function handleIncomingWebUrl(urlString) {
  const target = parseLascoOpenTarget(urlString);
  const win = app.isReady() ? mainPortalWindow() : null;
  if (target) {
    if (win) {
      win.webContents.send('open-portal-tab', target);
      showMainWindow();
    } else {
      pendingInitialPortalFullUrl = PORTAL_URL.replace(/\/$/, '') + target;
    }
    return;
  }
  if (win && !win.webContents.isLoading()) {
    openExternalAsBrowserTab(urlString, win);
  } else {
    pendingWebUrls.push(urlString);
  }
  if (app.isReady()) showMainWindow();
}

/** Any URL the OS opens with Lasco (lasco://, http, https). */
function handleIncomingUrl(urlString) {
  const kind = classifyIncomingUrl(urlString, LASCO_PROTOCOL);
  if (VM_MODE) {
    if (kind === 'web') queueOrOpenWebUrl(urlString);
    return;
  }
  if (kind === 'lasco') handleLascoDeepLink(urlString);
  else if (kind === 'web') handleIncomingWebUrl(urlString);
}

function registerLascoProtocolClient() {
  try {
    if (!getSettings().openLinksInApp) {
      app.removeAsDefaultProtocolClient(LASCO_PROTOCOL);
      return;
    }
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient(LASCO_PROTOCOL, process.execPath, [
          path.resolve(process.argv[1])
        ]);
      }
    } else {
      app.setAsDefaultProtocolClient(LASCO_PROTOCOL);
    }
  } catch (_) {
    // ignore registration errors (e.g. dev)
  }
}

/** ⌘K / Ctrl+K : la coquille ouvre sa palette et prend le clavier (la page web ne la voit pas). */
function openShellCommandPalette(win) {
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.focus();
  } catch (_) {
    return;
  }
  const message = commandPaletteMessage(commandPaletteShellKind({
    privateWindow: Boolean(privateWindowEntry(win)),
    vmMode: VM_MODE,
  }));
  win.webContents.send(message.channel, message.payload);
}

const portalGestureCooldowns = new WeakMap();

/** Alt+Flèche : historique d'un onglet du portail (la page mappe déjà ce raccourci). */
function relayPortalHistory(win, action) {
  if (!win || win.isDestroyed()) return;
  for (const input of portalHistoryKeyEvents(action)) {
    try {
      win.webContents.sendInputEvent(input);
    } catch (_) {
      return;
    }
  }
}

/**
 * Geste retour / avancer. Onglet web affiché : son historique, seulement s'il peut reculer
 * ou avancer. Sinon (onglet du portail) : la page du portail.
 */
function dispatchHistoryGesture(win, action) {
  if (!action || !win || win.isDestroyed()) return;
  const privateEntry = privateWindowEntry(win);
  const portalEntry = portalWindowEntry(win);
  const manager = (privateEntry || portalEntry) && (privateEntry || portalEntry).tabManager;
  if (manager && typeof manager.performHistoryGesture === 'function') {
    const result = manager.performHistoryGesture(action);
    if (result && result.shown) return;
  }
  if (privateWindowEntry(win) || VM_MODE) return;
  let cooldown = portalGestureCooldowns.get(win);
  if (!cooldown) {
    cooldown = createGestureCooldown(500);
    portalGestureCooldowns.set(win, cooldown);
  }
  if (!cooldown.take()) return;
  relayPortalHistory(win, action);
}

function installWindowHistoryGestures(win) {
  win.on('swipe', (_event, direction) => {
    dispatchHistoryGesture(win, actionFromSwipe(direction));
  });
  win.on('app-command', (event, command) => {
    const action = actionFromAppCommand(command);
    if (!action) return;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    dispatchHistoryGesture(win, action);
  });
}

/** Work area of the primary display (the dock excluded when it reserves space), for the VM window. */
function vmWindowBounds() {
  try {
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    if (width > 0 && height > 0) return { x, y, width, height };
  } catch (_) {
    // Screen not ready: Electron's default size, fit-browser.py of the image resizes it.
  }
  return {};
}

/**
 * A portal window. `main` is the usual Lasco window; `detached` holds tabs moved out of
 * another window and opens on `initialTab` (docs/tab-windows.md).
 */
function createWindow({
  role = 'main',
  initialTab = null,
  bounds = null,
  inactive = false,
  hidden = false,
  spareHref = null,
  /** Portal path loaded by a visible detached window without a tab to adopt (⌘N). */
  startHref = null,
  /** Key in the tab model: `main`, a saved detached window (restart), or a new one. */
  windowKey = null,
} = {}) {
  const tabWindowKey = windowKey || (role === 'main' ? MAIN_WINDOW_KEY : createWindowKey());
  // Main window: reopens as it was at quit (size, full screen or maximized, last workspace page).
  const mainRestore = role === 'main' && !VM_MODE ? getTabModel().mainWindowRestore() : null;
  if (mainRestore && !bounds) bounds = visibleWindowBounds(mainRestore.bounds);
  let iconPath;
  try {
    iconPath = getIconPath();
  } catch (_) {
    iconPath = null;
  }

  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  /* Transparent window so macOS vibrancy / Windows mica can show through chrome. */
  const usesSystemMaterial = isMac || isWin;

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    // VM mode: the window is the whole desktop of the Lasco computer (docs/vm-mode.md), never a 1280×800
    // window floating over the wallpaper, also when the VM relaunches Desktop after its window was closed.
    ...(VM_MODE && !bounds ? vmWindowBounds() : {}),
    ...(bounds || {}),
    /* Compact floor ~ Spotify desktop; sidebar auto-collapses in the web shell below ~1100px. */
    // Fenêtre de l'agent (conversation seule) : aussi étroite qu'une colonne ; les autres gardent 800 px.
    minWidth: isAgentWindowHref(startHref) ? 360 : 800,
    minHeight: 500,
    title: 'Lasco',
    frame: false,
    // A window that follows a dragged tab appears without taking focus (the drag stays in its source).
    // `hidden`: opened at login, Lasco starts in the menu bar only.
    show: !inactive && !hidden,
    backgroundColor: usesSystemMaterial ? '#00000000' : '#222222',
    /* Native close / minimize / zoom — visible even if the web preload bridge is late or missing */
    ...(isMac && {
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 16, y: 13 },
      /* Cursor-like frosted sidebar / title chrome (wallpaper tint + blur). */
      vibrancy: 'sidebar',
      visualEffectState: 'active',
    }),
    ...(isWin && {
      backgroundMaterial: 'mica',
    }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      partition: 'persist:portal',
      // Main window hidden: throttled like any browser tab, except while an agent works (syncMainWindowPace).
      backgroundThrottling: true,
      additionalArguments: [
        `${APP_VERSION_ARG_PREFIX}${app.getVersion()}`,
        `${PORTAL_ORIGIN_ARG_PREFIX}${PORTAL_ORIGIN}`,
        encodeTabWindowArg({ role, initialTab, windowKey: tabWindowKey }),
        ...(NO_AGENTS ? [NO_AGENTS_ARG] : []),
        ...(VM_MODE ? [VM_ARG_FOR_PRELOAD] : []),
        ...(examModeAvailable() ? [EXAM_AVAILABLE_ARG] : []),
      ]
    },
    ...(iconPath && { icon: iconPath })
  });

  if (process.platform === 'darwin' && app.dock && iconPath) {
    setIconSafe(app.dock, iconPath);
  }

  if (inactive && !hidden) win.showInactive();
  if (mainRestore && mainRestore.displayState) applySavedDisplayState(win, mainRestore.displayState, { hidden });
  win.once('ready-to-show', () => {
    if (win.isDestroyed() || inactive || hidden) return;
    win.focus();
    if (process.platform === 'darwin') {
      win.moveTop();
    }
  });

  const errorPagePath = path.join(__dirname, 'error.html');
  let autoRetryIntervalId = null;

  function stopAutoRetry() {
    if (autoRetryIntervalId) {
      clearInterval(autoRetryIntervalId);
      autoRetryIntervalId = null;
    }
  }

  function startAutoRetry() {
    if (autoRetryIntervalId) return;
    autoRetryIntervalId = setInterval(async () => {
      if (win.isDestroyed()) {
        stopAutoRetry();
        return;
      }
      const ok = await checkPortalReachable();
      if (ok) {
        stopAutoRetry();
        if (!win.isDestroyed()) {
          loadMainPortalUrl(win, PORTAL_URL);
        }
      }
    }, AUTO_RETRY_INTERVAL_MS);
  }

  const winId = win.id;
  // `spare`: hidden, pre-loaded detached window (never a drop target nor the next main window).
  portalWindows.set(winId, { win, role, windowKey: tabWindowKey, tabManager: null, browserContext: null, spare: Boolean(spareHref) });
  installWindowHistoryGestures(win);
  // Saved with the tab model, to reopen a detached window where it was (also at quit: saveTabWindowBounds).
  for (const name of ['moved', 'resized', 'show']) {
    win.on(name, () => saveTabWindowBounds(portalWindows.get(winId)));
  }
  for (const name of ['enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize']) {
    win.on(name, () => saveTabWindowDisplayState(portalWindows.get(winId)));
  }
  // Closed while full screen: the window may leave full screen on its way out, keep what was shown.
  win.on('close', () => {
    const entry = portalWindows.get(winId);
    saveTabWindowDisplayState(entry);
    if (entry) entry.displayStateFrozen = true;
  });
  if (role === 'main') {
    mainWindowRef = win;
    mainWindowFullPace = false;
    scheduleTrayRefresh();
  }
  // Windows / Linux : fenêtre sans cadre, donc sans barre de menus ; Ctrl+, ouvre les Réglages ici.
  if (process.platform !== 'darwin') {
    win.webContents.on('before-input-event', (event, input) => {
      if (isOpenSettingsShortcut(input, false)) {
        event.preventDefault();
        openSettings('general');
      }
    });
  }
  // A full page load (login, reload): moved tabs wait until the new page asks for them.
  win.webContents.on('did-navigate', () => tabAdoptQueue.reset(winId));
  // « Fenêtre » menu: a full page load (login, reload) drops the state until the portal reports it again.
  win.webContents.on('did-navigate', () => {
    if (win === mainWindowRef && trayPortalState !== null) {
      trayPortalState = null;
      scheduleTrayRefresh();
    }
    if (win !== mainWindowRef || appMenuState === null) return;
    appMenuState = null;
    installApplicationMenu();
  });
  // Lasco Code: a full reload of the portal (not an in-app navigation) ends its terminals and watchers.
  const webContentsRef = win.webContents;
  const releaseCodeWorkspace = () => {
    if (!codeCore) return;
    codeCore.terminals.killForWebContents(webContentsRef);
    codeCore.watchers.unwatchWebContents(webContentsRef);
  };
  win.webContents.on('did-navigate', releaseCodeWorkspace);
  win.webContents.on('render-process-gone', releaseCodeWorkspace);
  // Chat confirmation cards: hidden until the page reports their spot again.
  for (const name of ['resize', 'minimize', 'hide', 'enter-full-screen', 'leave-full-screen']) {
    win.on(name, () => hostOpsInlineConfirm && hostOpsInlineConfirm.invalidateAll());
  }
  win.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
    if (isMainFrame && hostOpsInlineConfirm) hostOpsInlineConfirm.invalidateAll();
  });
  // Background mode: closing the main window hides it, the portal keeps running (docs/background.md).
  win.on('close', (event) => {
    if (win !== mainWindowRef || !backgroundModeActive()) return;
    event.preventDefault();
    // Not closed after all: its full screen / maximized state is followed again.
    const entry = portalWindows.get(winId);
    if (entry) entry.displayStateFrozen = false;
    hideMainWindow(win);
    showBackgroundHintOnce();
  });
  win.on('closed', () => {
    releaseCodeWorkspace();
    stopAutoRetry();
    const entry = portalWindows.get(winId);
    if (entry && entry.tabManager) entry.tabManager.destroyAll();
    // Closed by the person: its tabs go (like Chrome). At quit, the session keeps them for the restart.
    if (!isQuitting && tabModel && tabWindowKey !== MAIN_WINDOW_KEY) tabModel.forgetWindow(tabWindowKey);
    portalWindows.delete(winId);
    tabAdoptQueue.forget(winId);
    if (spareTabWindow && spareTabWindow.win === win) spareTabWindow = null;
    if (mainWindowRef === win) {
      // The oldest detached window becomes the main one (bridges, badge, links).
      const next = [...portalWindows.values()].find((e) => !e.win.isDestroyed() && !e.spare && !e.floating)
        || [...portalWindows.values()].find((e) => !e.win.isDestroyed() && !e.spare);
      if (next) next.role = 'main';
      mainWindowRef = next ? next.win : null;
      // No portal window left on screen: the spare must not keep the app alive.
      if (!next) discardSpareTabWindow();
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (VM_MODE || !isMainFrame || win.isDestroyed()) return;
    // Don't show error page for aborted navigations (e.g. user navigated away)
    if (errorCode === -3) return;
    // A spare that failed to load is useless: the next detach opens a fresh window.
    if (portalWindows.get(winId)?.spare) {
      if (spareTabWindow && spareTabWindow.win === win) spareTabWindow = null;
      win.destroy();
      return;
    }
    win.loadFile(errorPagePath, {
      query: {
        code: String(errorCode),
        description: errorDescription || '',
        url: validatedURL || ''
      }
    });
    startAutoRetry();
  });

  const openOnboardingCheckout = createOnboardingCheckoutOpener({
    BrowserWindow,
    portalWindow: win,
    portalUrl: PORTAL_URL,
    returnToPortal: (target) => loadMainPortalUrl(win, PORTAL_URL.replace(/\/$/, '') + target),
  });
  win.webContents.on('will-navigate', (event, url) => {
    // VM mode: the shell page never navigates (pages open in web tabs).
    if (VM_MODE) {
      event.preventDefault();
      openExternalAsBrowserTab(url, win);
      return;
    }
    if (url === 'retry://reload') {
      event.preventDefault();
      stopAutoRetry();
      if (!win.isDestroyed()) {
        loadMainPortalUrl(win, PORTAL_URL);
      }
      return;
    }
    // Same-window links to external sites: open in the system browser instead of leaving the app
    let parsed;
    try {
      parsed = new URL(url);
    } catch (_) {
      return;
    }
    if (parsed.protocol === 'file:' || parsed.protocol === 'about:') {
      return;
    }
    // Microsoft returns to the https (or dev http) redirect that Azure already has.
    // Load that callback on the bundled origin so the exchange stays in this window.
    if (bundledRuntime) {
      const local = bundledFront.rewriteExternalNavigation(url, bundledRuntime.publicOrigin);
      if (local) {
        event.preventDefault();
        if (!win.isDestroyed()) loadMainPortalUrl(win, local);
        return;
      }
    }
    // Keep portal + OAuth IdP + API authorize inside Electron (otherwise Microsoft
    // login opens in Chrome, callback never returns here, and /exchange hangs/401s).
    if (!shouldNavigateInApp(url)) {
      event.preventDefault();
      if (!openOnboardingCheckout(url) && !openExternalAsBrowserTab(url, win)) {
        openUrlInDefaultBrowser(url);
      }
    }
  });

  if (VM_MODE) {
    // Desktop's own browser shell: never the portal, so never a Lasco session in the VM.
    win.loadFile(path.join(__dirname, 'vm-shell', 'index.html'));
    // Page alone (full screen) or whole browser, as asked by the control endpoint (`POST /v1/view`).
    win.once('ready-to-show', () => applyVmViewMode(win));
  } else if (spareHref || startHref) {
    loadMainPortalUrl(win, PORTAL_ORIGIN + (spareHref || startHref));
  } else if (role === 'detached' && initialTab) {
    loadMainPortalUrl(win, PORTAL_ORIGIN + initialTab.locationHref);
  } else {
    // Last workspace page (the portal sends a logged-out person to its login): never the hub again.
    const restoredUrl =
      mainRestore && mainRestore.startHref ? PORTAL_URL.replace(/\/$/, '') + mainRestore.startHref : null;
    const initialUrl = pendingInitialPortalFullUrl || restoredUrl || PORTAL_URL;
    pendingInitialPortalFullUrl = null;
    loadMainPortalUrl(win, initialUrl);
  }

  // Fenêtre d'appel du portail (docs/agent-call-window.md) : seul cas où une fenêtre s'ouvre depuis la coquille.
  const callWindowOpen = !VM_MODE && role !== 'private' ? wireCallWindow(win, screen, {
    onCallWindow: (child) => {
      portalCallMonitor.callWindowOpened(child);
      // Ouverte pendant un partage d'écran : exclue de la capture dès le départ.
      if (portalCallMonitor.state().sharing) protectCallWindow(child, true);
    },
  }) : () => null;
  win.webContents.setWindowOpenHandler((details) => {
    const callWindow = callWindowOpen(details);
    if (callWindow) return callWindow;
    const { url } = details;
    if (VM_MODE) {
      openExternalAsBrowserTab(url, win);
      return { action: 'deny' };
    }
    if (bundledRuntime) {
      const local = bundledFront.rewriteExternalNavigation(url, bundledRuntime.publicOrigin);
      if (local) {
        if (!win.isDestroyed()) loadMainPortalUrl(win, local);
        return { action: 'deny' };
      }
    }
    if (isPortalNavigationUrl(url)) {
      try {
        const target = new URL(url);
        win.webContents.send(
          'open-portal-tab',
          `${target.pathname}${target.search}${target.hash}`
        );
      } catch (_) {
        // Invalid portal URLs are denied below.
      }
      return { action: 'deny' };
    }
    // OAuth / API authorize: navigate the main window instead of spawning a popup.
    if (isOAuthProviderNavigationUrl(url) || isApiHostNavigationUrl(url)) {
      if (!win.isDestroyed()) {
        loadMainPortalUrl(win, url);
      }
      return { action: 'deny' };
    }
    if (!openOnboardingCheckout(url) && !openExternalAsBrowserTab(url, win)) {
      openUrlInDefaultBrowser(url);
    }
    return { action: 'deny' };
  });
  return win;
}

function updateAllIcons() {
  try {
    const iconPath = getIconPath();
    for (const w of BrowserWindow.getAllWindows()) {
      setIconSafe(w, iconPath);
    }
    if (process.platform === 'darwin' && app.dock) {
      setIconSafe(app.dock, iconPath);
    }
  } catch (_) { }
}

/**
 * Icône Lasco de la barre des menus (macOS) : à valider, en cours, non lus (docs/tray.md).
 * Le portail envoie son résumé (`tray-set-state`), Desktop y ajoute ses confirmations et harnais.
 */
let trayController = null;
/** Résumé du portail de la fenêtre principale ; `null` tant qu'il ne l'a pas envoyé (connexion, rechargement). */
let trayPortalState = null;
let trayRefreshTimer = null;

/**
 * Rythme de la fenêtre principale masquée (docs/background.md) : ralentie comme un onglet de navigateur,
 * sauf pendant un tour d'agent, un harnais ou une validation en attente.
 */
let mainWindowFullPace = false;
function syncMainWindowPace() {
  const win = mainWindowRef;
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  // Appel du portail en cours : la page fait vivre l'appel et la fenêtre d'appel, jamais ralentie.
  const fullPace = portalCallActive || mainWindowNeedsFullPace(buildTrayView(traySources()));
  if (fullPace === mainWindowFullPace) return;
  mainWindowFullPace = fullPace;
  win.webContents.setBackgroundThrottling(!fullPace);
}

function scheduleTrayRefresh() {
  syncMainWindowPace();
  if (!trayController || trayRefreshTimer) return;
  trayRefreshTimer = setTimeout(() => {
    trayRefreshTimer = null;
    if (trayController) trayController.refresh();
  }, 50);
}

function traySources() {
  return {
    portal: trayPortalState,
    hostConfirms: hostOpsInlineConfirm ? hostOpsInlineConfirm.list() : [],
    harnessRuns: harnessRunner ? harnessRunner.list() : [],
    hostOpsEnabled: Boolean(hostOpsStore && hostOpsStore.isEnabled()),
    noAgents: NO_AGENTS,
  };
}

function showMainWindow() {
  // Épreuve en cours (docs/exam-mode.md) : rien ne ramène le portail devant, l'épreuve reprend le focus.
  if (examModeController && examModeController.isActive()) {
    examModeController.focus();
    return null;
  }
  let win = mainPortalWindow();
  if (!win) {
    createWindow();
    win = mainPortalWindow();
  }
  if (!win) return null;
  restoreDetachedTabWindows();
  // Lasco hidden by app.hide() (background mode): unhide before showing the window.
  if (process.platform === 'darwin') app.show();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (process.platform === 'darwin') app.focus({ steal: true });
  const entry = portalWindows.get(win.id);
  if (entry && entry.hiddenFromFullScreen) {
    entry.hiddenFromFullScreen = false;
    if (!win.isFullScreen()) win.setFullScreen(true);
  }
  return win;
}

/**
 * Background mode and global shortcuts (docs/background.md).
 * `isQuitting`: a real quit (⌘Q, « Quitter Lasco », update): the main window then closes for good.
 */
let isQuitting = false;
/** Last registration result per shortcut: 'ok' | 'off' | 'unavailable'. */
const shortcutStatus = Object.fromEntries(SHORTCUT_IDS.map((id) => [id, 'off']));
/** Shortcuts released while the Réglages record a new one (the keys must reach the page). */
let shortcutsSuspended = false;

/** Closing hides only with the Lasco icon (menu bar, notification area, system tray): otherwise nothing would bring Lasco back. */
function backgroundModeActive() {
  return !isQuitting && Boolean(trayController) && getSettings().keepInBackground;
}

function hideMainWindow(win = mainPortalWindow()) {
  if (!win || win.isDestroyed()) return;
  // Without the menu bar icon, a hidden window could not be found again: minimize.
  if (!trayController) {
    win.minimize();
    return;
  }
  if (win.isFullScreen()) {
    // Hiding a full-screen window leaves an empty Space: leave full screen first.
    // Back in full screen at the next show (showMainWindow), saved as full screen meanwhile.
    const entry = portalWindows.get(win.id);
    if (entry) entry.hiddenFromFullScreen = true;
    win.once('leave-full-screen', () => {
      if (!win.isDestroyed()) hideMainWindow(win);
    });
    win.setFullScreen(false);
    return;
  }
  win.hide();
  // No other Lasco window on screen: give focus back to the previous app.
  const othersVisible = [...portalWindows.values()].some(
    (e) => e.win !== win && !e.win.isDestroyed() && e.win.isVisible()
  );
  if (process.platform === 'darwin' && !othersVisible) app.hide();
}

/** First time the window hides on close: say Lasco is still there and how to quit. */
function showBackgroundHintOnce() {
  if (getSettings().backgroundHintShown) return;
  getSettingsStore().set({ backgroundHintShown: true });
  if (!Notification.isSupported()) return;
  const quit = process.platform === 'darwin' ? '⌘Q pour quitter.' : 'Pour quitter : « Quitter Lasco » dans le menu de l’icône.';
  const hint = new Notification({
    title: 'Lasco reste ouvert',
    body: `Lasco continue dans ${trayPlaceLabel(process.platform)} : agents, validations et notifications. ${quit}`,
    silent: true,
  });
  hint.on('click', () => showMainWindow());
  hint.show();
}

/** Global shortcut « Afficher / masquer Lasco ». */
function toggleMainWindow() {
  const win = mainPortalWindow();
  if (win && win.isVisible() && !win.isMinimized() && win.isFocused()) hideMainWindow(win);
  else showMainWindow();
}

/** Global shortcut « Demander à Lasco » : Lasco devant, nouvelle conversation (même commande que le popover). */
function askLasco() {
  const win = showMainWindow();
  if (NO_AGENTS || !win || win.webContents.isDestroyed()) return;
  // Page not connected yet (login, reload): just show Lasco.
  if (!trayPortalState || !trayPortalState.canAsk) return;
  win.webContents.send('tray-command', { command: 'ask' });
}

const SHORTCUT_HANDLERS = { toggleWindow: toggleMainWindow, ask: askLasco };

/** Without agents (--no-agents), « Demander à Lasco » does not exist. */
function activeShortcutIds() {
  return SHORTCUT_IDS.filter((id) => !(NO_AGENTS && id === 'ask'));
}

/** (Re)register the global shortcuts from the settings. */
function applyGlobalShortcuts() {
  globalShortcut.unregisterAll();
  if (shortcutsSuspended) return;
  const { shortcuts } = getSettings();
  const active = activeShortcutIds();
  for (const id of SHORTCUT_IDS) {
    const accelerator = active.includes(id) ? shortcuts[id] : '';
    if (!accelerator) {
      shortcutStatus[id] = 'off';
      continue;
    }
    let ok = false;
    try {
      ok = globalShortcut.register(accelerator, SHORTCUT_HANDLERS[id]);
    } catch (_) {
      ok = false;
    }
    // false: another app already holds the combination.
    shortcutStatus[id] = ok ? 'ok' : 'unavailable';
  }
  scheduleTrayRefresh();
}

function suspendGlobalShortcuts() {
  if (shortcutsSuspended) return;
  shortcutsSuspended = true;
  globalShortcut.unregisterAll();
}

function resumeGlobalShortcuts() {
  if (!shortcutsSuspended) return;
  shortcutsSuspended = false;
  applyGlobalShortcuts();
}

function shortcutsSnapshot() {
  const { shortcuts } = getSettings();
  return activeShortcutIds().map((id) => ({
    id,
    accelerator: shortcuts[id],
    label: formatAccelerator(shortcuts[id]),
    defaultLabel: formatAccelerator(DEFAULT_SHORTCUTS[id]),
    isDefault: shortcuts[id] === DEFAULT_SHORTCUTS[id],
    status: shortcutStatus[id],
  }));
}

/** Windows: the Run key entry, with `--lasco-hidden` (same path + args to read it back). */
function windowsLoginItemOptions() {
  return { path: windowsLaunchPath(), args: [LOGIN_HIDDEN_ARG] };
}

/** Linux: XDG autostart file (Electron has no login item API there). */
function linuxAutostart() {
  return createLinuxAutostart({
    fs: require('fs'),
    dir: autostartDir({ homeDir: app.getPath('home') }),
    launchPath: linuxLaunchPath(),
  });
}

/**
 * « Ouvrir Lasco à l'ouverture de session » : l'état vient du système (modifiable aussi ailleurs :
 * Réglages Système, Gestionnaire des tâches, ~/.config/autostart).
 */
function loginItemSnapshot() {
  // In development the login item would launch the bare Electron binary.
  const off = { available: false, enabled: false, requiresApproval: false };
  if (!app.isPackaged) return off;
  try {
    if (process.platform === 'darwin') {
      const s = app.getLoginItemSettings();
      return { available: true, enabled: s.openAtLogin === true, requiresApproval: s.status === 'requires-approval' };
    }
    if (process.platform === 'win32') {
      const s = app.getLoginItemSettings(windowsLoginItemOptions());
      // Disabled in the Task Manager (« Démarrage ») : the entry exists but will not run.
      return { available: true, enabled: s.executableWillLaunchAtLogin === true, requiresApproval: false };
    }
    if (process.platform === 'linux') {
      return { available: true, enabled: linuxAutostart().isEnabled(), requiresApproval: false };
    }
  } catch (err) {
    console.warn('[login-item] read failed:', err && err.message);
  }
  return off;
}

function setOpenAtLogin(enabled) {
  if (process.platform === 'darwin') app.setLoginItemSettings({ openAtLogin: enabled });
  else if (process.platform === 'win32') app.setLoginItemSettings({ openAtLogin: enabled, ...windowsLoginItemOptions() });
  else if (process.platform === 'linux') linuxAutostart().setEnabled(enabled);
}

/** Opened by the session login with background mode on: start with the Lasco icon only. */
function openedAtLoginInBackground() {
  if (!app.isPackaged || !getSettings().keepInBackground) return false;
  if (process.platform !== 'darwin') return launchedHidden(process.argv);
  try {
    return app.getLoginItemSettings().wasOpenedAtLogin === true;
  } catch (_) {
    return false;
  }
}

function setupTray() {
  if (trayController) return;
  try {
    trayController = createTrayController({
      Tray,
      BrowserWindow,
      Menu,
      nativeImage,
      nativeTheme,
      screen,
      iconDir: path.join(__dirname, '..', 'build', 'tray'),
      getSources: traySources,
      onPortalCommand: (command, payload, { focus }) => {
        if (!TRAY_PORTAL_COMMANDS.includes(command)) return;
        const win = focus ? showMainWindow() : mainPortalWindow();
        if (!win || win.webContents.isDestroyed()) return;
        win.webContents.send('tray-command', { command, ...payload });
      },
      onNativeAction: (action) => {
        if (action === 'show-main') showMainWindow();
        else if (action === 'settings') {
          showMainWindow();
          openSettings('general');
        } else if (action === 'quit') app.quit();
        else if (action === 'pause-host-ops' && hostOpsStore) {
          hostOpsStore.setEnabled(false);
          refreshSettings();
          scheduleTrayRefresh();
        }
      },
    });
    trayController.refresh();
  } catch (err) {
    // Linux without a system tray (StatusNotifier / AppIndicator): no icon, so no background mode.
    console.warn('[tray] unavailable:', err && err.message);
    trayController = null;
  }
}

function registerWindowIPC() {
  registerCallWindowIpc(ipcMain, BrowserWindow);

  ipcMain.handle('window-close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.close();
  });
  ipcMain.handle('window-minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.minimize();
  });
  ipcMain.handle('window-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) {
      win.isMaximized() ? win.unmaximize() : win.maximize();
    }
  });
  ipcMain.handle('window-is-maximized', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win && !win.isDestroyed() && win.isMaximized();
  });
  ipcMain.handle('settings-get', () => getSettings());
  ipcMain.handle('settings-set-open-links-in-app', (event, enabled) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win !== mainWindowRef || typeof enabled !== 'boolean') return getSettings();
    const next = getSettingsStore().set({ openLinksInApp: enabled });
    registerLascoProtocolClient();
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('settings-changed', next);
    }
    return next;
  });
  ipcMain.handle('update-get-status', () => buildUpdateSnapshot());
  ipcMain.handle('update-check-now', async () => {
    await checkForUpdates();
    return buildUpdateSnapshot();
  });
  ipcMain.handle('update-install-now', () => {
    if (updateState.status !== 'downloaded') return false;
    quitAndInstallUpdate();
    return true;
  });

  const assertFromMainWindow = (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return Boolean(win && !win.isDestroyed() && win === mainWindowRef);
  };

  // « Fenêtre » menu: the portal shell (main frame of the main window) reports labels and checkmarks.
  ipcMain.on('app-menu-set-state', (event, state) => {
    const frame = event.senderFrame;
    if (!assertFromMainWindow(event) || !frame || frame !== event.sender.mainFrame) return;
    let origin = null;
    try {
      origin = urlOrigin(frame.url);
    } catch {
      return;
    }
    if (origin !== PORTAL_ORIGIN) return;
    const next = normalizeAppMenuState(state);
    if (JSON.stringify(next) === JSON.stringify(appMenuState)) return;
    appMenuState = next;
    installApplicationMenu();
  });

  // --- Téléchargements (docs/downloads.md) : toute fenêtre du portail, cadre principal, origine du portail ---
  const downloadsSender = (event) => {
    const frame = event.senderFrame;
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return false;
    if (!frame || frame !== event.sender.mainFrame) return false;
    try {
      return urlOrigin(frame.url) === PORTAL_ORIGIN;
    } catch {
      return false;
    }
  };
  const downloadActions = {
    'downloads-list': 'list',
    'downloads-pause': 'pause',
    'downloads-resume': 'resume',
    'downloads-cancel': 'cancel',
    'downloads-retry': 'retry',
    'downloads-keep-dangerous': 'keepDangerous',
    'downloads-open': 'open',
    'downloads-show': 'show',
    'downloads-remove': 'remove',
    'downloads-clear': 'clear',
    'downloads-open-directory': 'openDirectory',
  };
  for (const [channel, method] of Object.entries(downloadActions)) {
    ipcMain.handle(channel, (event, payload) => {
      if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
      return getDownloadService()[method](payload && typeof payload === 'object' ? payload : {});
    });
  }
  // Extensions Chrome (docs/extensions.md) : mêmes fenêtres que les téléchargements.
  if (!VM_MODE) getExtensionsWiring().registerIpc({ isShellSender: downloadsSender, tabManagerFor });
  ipcMain.handle('downloads-open-settings', (event) => {
    if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
    openSettings('downloads');
    return { ok: true };
  });

  // --- Capture d'écran (docs/page-capture.md) : même fenêtres que les téléchargements ---
  /**
   * `target: 'file'` (défaut) : enregistrée dans les Téléchargements et copiée dans le
   * presse-papiers ; `'assistant'` : PNG renvoyé à la page (pièce jointe du chat), rien sur le disque.
   */
  const deliverCapture = (shot, { target, url, title, source }) => {
    if (!shot || !shot.ok) return shot || { ok: false, error: 'capture-failed' };
    const filename = captureFilename({ url, title });
    const meta = { width: shot.width, height: shot.height, mode: shot.mode, truncated: Boolean(shot.truncated), fallback: Boolean(shot.fallback), filename };
    if (target === 'assistant') return { ok: true, ...meta, data: new Uint8Array(shot.png) };
    const saved = getDownloadService().saveFile({ name: filename, data: shot.png, mimeType: 'image/png', url: source === 'web' ? url : '', source });
    let copied = false;
    try {
      clipboard.writeImage(nativeImage.createFromBuffer(shot.png));
      copied = true;
    } catch (_) {
      // Image trop grande pour le presse-papiers : le fichier reste.
    }
    if (!saved.ok && !copied) return { ok: false, error: saved.error || 'capture-failed' };
    return { ok: true, ...meta, copied, item: saved.ok ? saved.item : null };
  };
  ipcMain.handle('browser-tab-capture-ready', (event) => {
    if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    return manager ? manager.setCaptureReady() : { ok: false, error: 'forbidden' };
  });
  ipcMain.handle('browser-tab-capture-save', async (event, payload) => {
    if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    const p = payload && typeof payload === 'object' ? payload : {};
    const shot = await manager.captureImage({ tabId: p.tabId, mode: p.mode });
    return deliverCapture(shot, { target: p.target, url: shot && shot.url, title: shot && shot.title, source: 'web' });
  });
  // Page du portail (iframe de l'onglet) : partie visible, découpée dans la fenêtre elle-même.
  /** Cadre envoyé par la page (pixels CSS) → points de la fenêtre, borné à la fenêtre. */
  function portalCaptureRect(win, r) {
    if (!r || typeof r !== 'object') return null;
    const [cw, ch] = win.getContentSize();
    // Le cadre est en pixels CSS de la page ; `capturePage` attend des points de la fenêtre.
    const zoom = win.webContents.getZoomFactor() || 1;
    const rect = {
      x: Math.max(0, Math.round((Number(r.x) || 0) * zoom)),
      y: Math.max(0, Math.round((Number(r.y) || 0) * zoom)),
      width: Math.floor((Number(r.width) || 0) * zoom),
      height: Math.floor((Number(r.height) || 0) * zoom),
    };
    rect.width = Math.min(rect.width, cw - rect.x);
    rect.height = Math.min(rect.height, ch - rect.y);
    return rect.width > 0 && rect.height > 0 ? rect : 'invalid';
  }

  ipcMain.handle('browser-portal-capture-save', async (event, payload) => {
    if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
    const win = BrowserWindow.fromWebContents(event.sender);
    const p = payload && typeof payload === 'object' ? payload : {};
    const rect = portalCaptureRect(win, p.rect);
    if (rect === 'invalid') return { ok: false, error: 'invalid-rect' };
    const shot = await captureVisible(win.webContents, rect || undefined);
    const title = typeof p.title === 'string' ? p.title.slice(0, 120) : '';
    return deliverCapture(shot, { target: p.target, url: '', title, source: 'portal' });
  });

  // Miniature d'une page du portail pour l'aperçu au survol des onglets (docs/tab-preview.md) : partie
  // de la fenêtre où l'onglet est affiché, rendue à la page qui la demande, jamais enregistrée.
  ipcMain.handle('browser-portal-preview-capture', async (event, payload) => {
    if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
    const win = BrowserWindow.fromWebContents(event.sender);
    const p = payload && typeof payload === 'object' ? payload : {};
    const rect = portalCaptureRect(win, p.rect);
    if (!rect || rect === 'invalid') return { ok: false, error: 'invalid-rect' };
    try {
      const image = await win.webContents.capturePage(rect);
      if (image.isEmpty()) return { ok: false, error: 'empty-capture' };
      const output = image.getSize().width > THUMBNAIL_WIDTH ? image.resize({ width: THUMBNAIL_WIDTH, quality: 'good' }) : image;
      const size = output.getSize();
      return {
        ok: true,
        thumbnail: {
          dataUrl: `data:image/jpeg;base64,${output.toJPEG(THUMBNAIL_JPEG_QUALITY).toString('base64')}`,
          width: size.width,
          height: size.height,
          capturedAt: Date.now(),
        },
      };
    } catch (_) {
      return { ok: false, error: 'capture-failed' };
    }
  });

  // --- Enregistrer en PDF (docs/zoom-and-pdf.md) : même fenêtres que les téléchargements ---
  ipcMain.handle('browser-tab-pdf-ready', (event) => {
    if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    return manager ? manager.setPdfReady() : { ok: false, error: 'forbidden' };
  });
  ipcMain.handle('browser-tab-save-pdf', async (event, payload) => {
    if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    const p = payload && typeof payload === 'object' ? payload : {};
    const pdf = await manager.renderPdf({ tabId: p.tabId });
    if (!pdf || !pdf.ok) return pdf || { ok: false, error: 'pdf-failed' };
    const filename = pdfFilename({ url: pdf.url, title: pdf.title });
    const saved = getDownloadService().saveFile({ name: filename, data: pdf.data, mimeType: 'application/pdf', url: pdf.url, source: 'web' });
    if (!saved.ok) return { ok: false, error: saved.error || 'pdf-failed' };
    return { ok: true, filename: saved.item.filename, item: saved.item };
  });

  // --- Host operations: bridge for the web app (strictly validated natively) ---
  /** Cadre principal de la fenêtre principale, chargé depuis l'origine exacte du portail. */
  const trustedPortalSender = (event) => {
    const frame = event.senderFrame;
    return isTrustedHostOpsSender({
      isMainWindow: assertFromMainWindow(event),
      isMainFrame: Boolean(frame && frame === event.sender.mainFrame),
      frameUrl: frame ? frame.url : null,
      allowedOrigins: [PORTAL_ORIGIN],
    });
  };
  const trustedHostOpsSender = (event) => !NO_AGENTS && trustedPortalSender(event);

  // --- My Drive → dossier de cet ordinateur (indépendant des agents) ---
  registerDriveSyncIpc({
    ipcMain,
    store: getDriveSyncStore(),
    onDemand: getDriveOnDemand(),
    fsOps: createDriveSyncFsOps({
      manifestDir: path.join(app.getPath('userData'), 'drive-sync'),
      // Stockage local en http en développement seulement.
      allowHttp: new URL(PORTAL_ORIGIN).protocol === 'http:',
      // Miroir : un fichier retiré de My Drive part à la corbeille du système, récupérable.
      trashItem: (p) => shell.trashItem(p),
    }),
    isTrustedPortalSender: trustedPortalSender,
    isFromSettings: (event) => fromSettings(event),
    pickFolder: async (current) => {
      const win = settingsSurface && settingsSurface.window ? settingsSurface.window : mainPortalWindow();
      const options = {
        title: 'Dossier de synchronisation My Drive',
        buttonLabel: 'Choisir',
        defaultPath: current || app.getPath('documents'),
        properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
      };
      const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      return res.canceled || !res.filePaths || !res.filePaths[0] ? null : res.filePaths[0];
    },
    openFolder: (folder) => void shell.openPath(folder),
    showItemInFolder: (file) => shell.showItemInFolder(file),
    openSettings: () => openSettings('drive'),
    refreshSettings: () => refreshSettings(),
    notifyPortal: (config) => {
      const win = mainPortalWindow();
      if (win && !win.webContents.isDestroyed()) win.webContents.send('drive-sync-config-changed', config);
      refreshSettings();
    },
  });
  const forbidden = { ok: false, status: 'error', error: { code: 'forbidden', message: 'Origine non autorisée.' } };
  ipcMain.handle('host-ops-capabilities', (event) => {
    if (!trustedHostOpsSender(event)) return { available: false, enabled: false, operations: [] };
    return ensureHostOps().getCapabilities();
  });
  ipcMain.handle('host-ops-execute', (event, request) => {
    if (!trustedHostOpsSender(event)) return forbidden;
    return ensureHostOps().execute(request);
  });
  ipcMain.handle('host-ops-cancel', (event, requestId) => {
    if (!trustedHostOpsSender(event)) return forbidden;
    return ensureHostOps().cancel(requestId);
  });
  // Profil > « Cet ordinateur » : état, désactivation, révocation ; l'activation est décidée par un dialogue natif.
  const unavailable = { ok: false, error: { code: 'forbidden', message: 'Origine non autorisée.' } };
  ipcMain.handle('host-ops-web-status', (event) => {
    if (!trustedHostOpsSender(event)) return { available: false };
    return ensureHostOpsWebSettings().status();
  });
  ipcMain.handle('host-ops-web-disable', (event, feature) => {
    if (!trustedHostOpsSender(event)) return unavailable;
    return ensureHostOpsWebSettings().disable(feature);
  });
  ipcMain.handle('host-ops-web-request-enable', (event, feature) => {
    if (!trustedHostOpsSender(event)) return unavailable;
    return ensureHostOpsWebSettings().requestEnable(feature);
  });
  ipcMain.handle('host-ops-web-revoke-all', (event) => {
    if (!trustedHostOpsSender(event)) return unavailable;
    return ensureHostOpsWebSettings().revokeAll();
  });
  ipcMain.handle('host-ops-web-open-settings', (event) => {
    if (!trustedHostOpsSender(event)) return unavailable;
    return ensureHostOpsWebSettings().open();
  });
  // Chat confirmation cards: the page reports where its placeholder is; only the native card decides.
  ipcMain.on('host-ops-confirm-place', (event, message) => {
    if (!trustedHostOpsSender(event) || !hostOpsInlineConfirm || !message || typeof message !== 'object') return;
    const zoom = event.sender.getZoomFactor() || 1;
    const p = message.placement && typeof message.placement === 'object' ? message.placement : null;
    const placement = p
      ? { visible: p.visible === true, x: p.x * zoom, y: p.y * zoom, width: p.width * zoom, height: p.height * zoom }
      : null;
    hostOpsInlineConfirm.place(String(message.id || ''), placement);
  });
  ipcMain.handle('host-ops-confirm-pending', (event) => {
    if (!trustedHostOpsSender(event) || !hostOpsInlineConfirm) return [];
    return hostOpsInlineConfirm.list();
  });
  ipcMain.on('confirm-card-decide', (event, index) => {
    const card = confirmCards.get(event.sender.id);
    if (!card || event.senderFrame !== event.sender.mainFrame || !String(event.senderFrame.url).startsWith('file:')) return;
    card.onDecide(Number(index));
  });
  ipcMain.on('confirm-card-size', (event, height) => {
    const card = confirmCards.get(event.sender.id);
    if (!card) return;
    card.onSize(Number(height));
  });
  // --- Harnais de code (Claude Code, Codex, Cursor, Vibe) : même expéditeur de confiance ---
  ipcMain.handle('code-harness-status', async (event) => {
    if (!trustedHostOpsSender(event)) return { enabled: false, harnesses: [] };
    return ensureHarnessRunner().status();
  });
  ipcMain.handle('code-harness-start', (event, request) => {
    if (!trustedHostOpsSender(event)) return unavailable;
    return ensureHarnessRunner().start(request);
  });
  ipcMain.handle('code-harness-stop', (event, runId) => {
    if (!trustedHostOpsSender(event) || typeof runId !== 'string') return unavailable;
    return ensureHarnessRunner().stop(runId);
  });
  ipcMain.handle('code-harness-stop-request', (event, requestId) => {
    if (!trustedHostOpsSender(event) || typeof requestId !== 'string') return unavailable;
    return ensureHarnessRunner().stopByRequest(requestId);
  });
  ipcMain.handle('code-harness-runs', (event) => {
    if (!trustedHostOpsSender(event)) return [];
    return ensureHarnessRunner().list();
  });
  ipcMain.handle('code-harness-login', (event, harnessId) => {
    if (!trustedHostOpsSender(event) || typeof harnessId !== 'string') return unavailable;
    return ensureHarnessRunner().login(harnessId);
  });
  ipcMain.handle('code-harness-retry', (event, runId) => {
    if (!trustedHostOpsSender(event) || typeof runId !== 'string') return unavailable;
    return ensureHarnessRunner().retry(runId);
  });
  ipcMain.handle('code-harness-follow-up', (event, runId, prompt) => {
    if (!trustedHostOpsSender(event) || typeof runId !== 'string' || typeof prompt !== 'string') return unavailable;
    return ensureHarnessRunner().followUp(runId, prompt);
  });
  ipcMain.handle('code-harness-open-login', (event, harnessId) => {
    if (!trustedHostOpsSender(event) || typeof harnessId !== 'string') return unavailable;
    return openHarnessLogin(harnessId);
  });
  // --- Lasco Code workspace: portal main frame of any portal window (a Code tab can be detached) ---
  const trustedCodeSender = (event) => {
    if (NO_AGENTS) return false;
    const frame = event.senderFrame;
    return isTrustedHostOpsSender({
      isMainWindow: Boolean(portalWindowEntry(BrowserWindow.fromWebContents(event.sender))),
      isMainFrame: Boolean(frame && frame === event.sender.mainFrame),
      frameUrl: frame ? frame.url : null,
      allowedOrigins: [PORTAL_ORIGIN],
    });
  };
  ipcMain.handle('code-workspace-invoke', (event, message) => {
    if (!trustedCodeSender(event)) return forbidden;
    const m = message && typeof message === 'object' ? message : {};
    return ensureCodeWorkspace().invoke(m.method, m.payload, { webContents: event.sender });
  });
  ipcMain.on('code-terminal-input', (event, message) => {
    if (!trustedCodeSender(event) || !codeCore || !message || typeof message !== 'object') return;
    codeCore.terminals.write(event.sender, message.id, message.data);
  });
  ipcMain.on('code-terminal-resize', (event, message) => {
    if (!trustedCodeSender(event) || !codeCore || !message || typeof message !== 'object') return;
    codeCore.terminals.resize(event.sender, message.id, message.cols, message.rows);
  });

  // --- Detached tab windows (docs/tab-windows.md): portal main frame of a portal window ---
  const tabWindowSender = (event) => {
    const entry = portalWindowEntry(BrowserWindow.fromWebContents(event.sender));
    const frame = event.senderFrame;
    if (!entry || !frame || frame !== event.sender.mainFrame) return null;
    try {
      if (urlOrigin(frame.url) !== PORTAL_ORIGIN) return null;
    } catch (_) {
      return null;
    }
    return entry;
  };
  const readTab = (payload) =>
    sanitizeTabDescriptor(payload && typeof payload === 'object' ? payload.tab : null, { sanitizeBrowserUrl });
  const readPoint = (payload) => {
    const p = payload && typeof payload === 'object' ? payload : {};
    return Number.isFinite(p.screenX) && Number.isFinite(p.screenY)
      ? { x: Math.round(p.screenX), y: Math.round(p.screenY) }
      : null;
  };
  // The page subscribed to `tab-window-adopt`: hand it the tabs that arrived while it loaded.
  ipcMain.handle('tab-window-ready', (event) => {
    const entry = tabWindowSender(event);
    if (!entry) return { ok: false, tabs: [] };
    return { ok: true, role: entry.role, tabs: tabAdoptQueue.ready(entry.win.id) };
  });
  // The page is about to detach a tab (tab menu opened, tab drag started): load the spare window.
  ipcMain.handle('tab-window-prewarm', (event, payload) => {
    const entry = tabWindowSender(event);
    if (!entry || entry.spare) return { ok: false, error: 'forbidden' };
    const href = payload && typeof payload === 'object' ? payload.href : null;
    if (!isPortalPath(href)) return { ok: false, error: 'invalid-href' };
    return { ok: prewarmSpareTabWindow(href) };
  });
  // ⌘N / Ctrl+N: a new window on the new-tab page (`href`: the portal's new-tab path).
  ipcMain.handle('tab-window-open', (event, payload) => {
    const entry = tabWindowSender(event);
    if (!entry || entry.spare) return { ok: false, error: 'forbidden' };
    const href = payload && typeof payload === 'object' ? payload.href : null;
    if (!isPortalPath(href)) return { ok: false, error: 'invalid-href' };
    return { ok: Boolean(openNewTabWindow(href, entry.win)) };
  });
  ipcMain.handle('tab-window-detach', (event, payload) => {
    const entry = tabWindowSender(event);
    if (!entry) return { ok: false, error: 'forbidden' };
    const tab = readTab(payload);
    if (!tab) return { ok: false, error: 'invalid-tab' };
    // « Incruster l'onglet » (docs/picture-in-picture.md) : page du portail seulement.
    if (payload && payload.float === true) {
      if (tab.kind !== 'internal') return { ok: false, error: 'invalid-tab' };
      return openFloatingPortalTab(tab, { sourceWindow: entry.win })
        ? { ok: true, action: 'floated' }
        : { ok: false, error: 'float-failed' };
    }
    openDetachedTabWindow(tab, { point: readPoint(payload), sourceWindow: entry.win });
    return { ok: true, action: 'detached' };
  });
  ipcMain.handle('tab-window-attach', (event, payload) => {
    const entry = tabWindowSender(event);
    if (!entry) return { ok: false, error: 'forbidden' };
    if (entry.role === 'main') return { ok: false, error: 'already-main' };
    const tab = readTab(payload);
    if (!tab) return { ok: false, error: 'invalid-tab' };
    const target = mainPortalWindow();
    if (!target) return { ok: false, error: 'no-main-window' };
    deliverTabToWindow(target, tab);
    return { ok: true, action: 'attached' };
  });
  // Tab dragged out of its window (like Chrome): the window appears as soon as the tab leaves the
  // strip and follows the cursor; the page reports the release (`tab-window-drag-end`).
  // Only tab of a window: the window itself follows the cursor.
  const DRAG_FOLLOW_MS = 16;
  const DRAG_MAX_MS = 60_000;
  /** Tab offset in a new detached window (sidebar and Lasco AI hidden: first tab near the left). */
  const DETACHED_TAB_GRAB = { x: 150, y: 22 };
  let tabDrag = null;
  const portalWindowList = () =>
    portalWindowsFrontToBack().map((e) => ({
      id: e.win.id,
      win: e.win,
      bounds: e.win.getBounds(),
      minimized: e.win.isMinimized(),
      visible: e.win.isVisible(),
    }));
  const sendDragHover = (windowId, payload) => {
    const target = portalWindows.get(windowId);
    if (target && !target.win.isDestroyed()) target.win.webContents.send('tab-window-drag-hover', payload);
  };
  /** The window that moves with the cursor: the new window, or the source when it holds the only tab. */
  const movingWindow = (drag) => (drag.mode === 'move' ? portalWindows.get(drag.sourceId)?.win : drag.floating);
  // Hovering another Lasco window: it shows the tab in its strip (live preview) and the moving
  // window fades out, like Chrome snapping a tab into another strip.
  const updateDragHover = (drag, cursor) => {
    const target = resolveTabDropTarget({
      windows: portalWindowList(),
      point: cursor,
      sourceId: drag.sourceId,
      floatingId: drag.floating ? drag.floating.id : null,
    });
    const hoverId = target.kind === 'window' ? target.id : null;
    if (hoverId !== drag.hoverId) {
      if (drag.hoverId) sendDragHover(drag.hoverId, null);
      drag.hoverId = hoverId;
      const moving = movingWindow(drag);
      if (moving && !moving.isDestroyed()) moving.setOpacity(hoverId ? 0 : 1);
    }
    if (hoverId) {
      sendDragHover(hoverId, {
        tab: { id: drag.tab.id, kind: drag.tab.kind, title: drag.tab.title, favicon: drag.tab.favicon },
        screenX: cursor.x,
        screenY: cursor.y,
      });
    }
  };
  const stopTabDragFollow = () => {
    if (!tabDrag) return;
    clearInterval(tabDrag.timer);
    clearTimeout(tabDrag.expiry);
    if (tabDrag.hoverId) sendDragHover(tabDrag.hoverId, null);
    tabDrag.hoverId = null;
    const moving = movingWindow(tabDrag);
    if (moving && !moving.isDestroyed()) moving.setOpacity(1);
  };
  const endTabDrag = ({ keepFloating }) => {
    if (!tabDrag) return null;
    const drag = tabDrag;
    stopTabDragFollow();
    tabDrag = null;
    if (!keepFloating && drag.floating && !drag.floating.isDestroyed()) drag.floating.close();
    return drag;
  };
  const startFollowing = (win, offset) => {
    let last = null;
    const timer = setInterval(() => {
      if (win.isDestroyed()) return endTabDrag({ keepFloating: false });
      const cursor = screen.getCursorScreenPoint();
      if (last && last.x === cursor.x && last.y === cursor.y) return;
      last = cursor;
      const { x, y } = followPosition(cursor, offset);
      win.setPosition(x, y);
      if (tabDrag) updateDragHover(tabDrag, cursor);
    }, DRAG_FOLLOW_MS);
    // Safety net: a release the page never reported.
    const expiry = setTimeout(() => endTabDrag({ keepFloating: true }), DRAG_MAX_MS);
    return { timer, expiry };
  };
  ipcMain.handle('tab-window-drag-out', (event, payload) => {
    const entry = tabWindowSender(event);
    if (!entry) return { ok: false, error: 'forbidden' };
    const tab = readTab(payload);
    const point = readPoint(payload) || screen.getCursorScreenPoint();
    if (!tab) return { ok: false, error: 'invalid-tab' };
    endTabDrag({ keepFloating: false });
    const grab = payload.grabOffset && typeof payload.grabOffset === 'object' ? payload.grabOffset : {};
    if (payload.onlyTab === true) {
      const offset = {
        x: Number.isFinite(grab.x) ? Math.max(0, grab.x) : 200,
        y: Number.isFinite(grab.y) ? Math.max(0, grab.y) : 20,
      };
      tabDrag = { sourceId: entry.win.id, tab, floating: null, mode: 'move', ...startFollowing(entry.win, offset) };
      return { ok: true, mode: 'move' };
    }
    const [width, height] = entry.win.getSize();
    const pos = followPosition(point, DETACHED_TAB_GRAB);
    const floatingBounds = { width, height, x: pos.x, y: pos.y };
    const floating =
      takeSpareTabWindow(tab, { bounds: floatingBounds, inactive: true }) ||
      createWindow({ role: 'detached', initialTab: tab, bounds: floatingBounds, inactive: true });
    tabDrag = { sourceId: entry.win.id, tab, floating, mode: 'window', ...startFollowing(floating, DETACHED_TAB_GRAB) };
    return { ok: true, mode: 'window' };
  });
  // Back over the tab strip before release: no new window after all.
  ipcMain.handle('tab-window-drag-cancel', (event) => {
    const entry = tabWindowSender(event);
    if (!entry || !tabDrag || tabDrag.sourceId !== entry.win.id) return { ok: false };
    endTabDrag({ keepFloating: tabDrag.mode === 'move' });
    return { ok: true };
  });
  ipcMain.handle('tab-window-drag-end', (event, payload) => {
    const entry = tabWindowSender(event);
    if (!entry || !tabDrag || tabDrag.sourceId !== entry.win.id) return { ok: false, error: 'no-drag' };
    const point = readPoint(payload) || screen.getCursorScreenPoint();
    const drag = tabDrag;
    stopTabDragFollow();
    const windows = portalWindowList();
    const target = resolveTabDropTarget({
      windows,
      point,
      sourceId: drag.sourceId,
      floatingId: drag.floating ? drag.floating.id : null,
    });
    if (target.kind === 'window') {
      endTabDrag({ keepFloating: false });
      // Dropped where the preview stood: the page inserts the tab at that point of its strip.
      deliverTabToWindow(windows.find((w) => w.id === target.id).win, { ...drag.tab, dropScreenX: point.x });
      return { ok: true, action: 'attached' };
    }
    if (drag.mode === 'move') {
      endTabDrag({ keepFloating: true });
      return { ok: true, action: 'moved' };
    }
    if (target.kind === 'source') {
      endTabDrag({ keepFloating: false });
      return { ok: true, action: 'cancelled' };
    }
    const kept = endTabDrag({ keepFloating: true });
    if (kept.floating && !kept.floating.isDestroyed()) {
      kept.floating.focus();
      if (process.platform === 'darwin') kept.floating.moveTop();
    }
    return { ok: true, action: 'detached' };
  });
  // Recherche dans les onglets (⌘⇧A) : chaque fenêtre publie ses onglets (titre, adresse, icône),
  // la bulle d'une fenêtre liste ceux des autres et peut y aller ou les fermer.
  ipcMain.handle('tab-window-publish-tabs', (event, payload) => {
    const entry = tabWindowSender(event);
    if (!entry || entry.spare) return { ok: false, error: 'forbidden' };
    entry.tabSummary = sanitizeTabSummary(payload);
    return { ok: true };
  });
  ipcMain.handle('tab-window-list-tabs', (event) => {
    const entry = tabWindowSender(event);
    if (!entry || entry.spare) return { ok: false, windows: [] };
    const windows = portalWindowsFrontToBack()
      .filter((other) => other !== entry && Array.isArray(other.tabSummary) && other.tabSummary.length > 0)
      .map((other) => ({ windowId: other.win.id, role: other.role, tabs: other.tabSummary }));
    return { ok: true, windows };
  });
  ipcMain.handle('tab-window-activate-tab', (event, payload) => {
    const entry = tabWindowSender(event);
    if (!entry || entry.spare) return { ok: false, error: 'forbidden' };
    const p = payload && typeof payload === 'object' ? payload : {};
    const target = Number.isInteger(p.windowId) ? portalWindows.get(p.windowId) : null;
    if (!target || target === entry || target.spare || target.win.isDestroyed()) {
      return { ok: false, error: 'no-window' };
    }
    const tabId = typeof p.tabId === 'string' ? p.tabId : '';
    if (!Array.isArray(target.tabSummary) || !target.tabSummary.some((tab) => tab.id === tabId)) {
      return { ok: false, error: 'no-tab' };
    }
    const action = p.action === 'close' ? 'close' : 'select';
    if (action === 'select') {
      if (target.win.isMinimized()) target.win.restore();
      target.win.show();
      target.win.focus();
    } else {
      // Optimiste : la liste suivante ne le montre plus, la fenêtre republiera ses onglets.
      target.tabSummary = target.tabSummary.filter((tab) => tab.id !== tabId);
    }
    target.win.webContents.send('tab-window-tab-action', { tabId, action });
    return { ok: true };
  });
  // --- Tab model (docs/tab-model.md): the page of a portal window reads and commits its strip ---
  ipcMain.on('tab-model-read-sync', (event) => {
    const entry = tabWindowSender(event);
    event.returnValue = entry ? getTabModel().readWindow(entry.windowKey) : null;
  });
  ipcMain.handle('tab-model-commit', (event, payload) => {
    const entry = tabWindowSender(event);
    // The spare is not a window of the person yet: its « Nouvel onglet » is never saved.
    if (!entry || entry.spare) return { ok: false, error: 'forbidden' };
    const revision = getTabModel().commit(entry.windowKey, payload);
    return revision ? { ok: true, revision } : { ok: false, error: 'invalid' };
  });

  // A detached window whose last tab left (closed, attached or dragged away).
  ipcMain.handle('tab-window-close', (event) => {
    const entry = tabWindowSender(event);
    if (!entry || entry.role !== 'detached') return { ok: false, error: 'forbidden' };
    setImmediate(() => {
      if (!entry.win.isDestroyed()) entry.win.close();
    });
    return { ok: true };
  });

  // --- Réglages (Desktop modal only, never reachable from web pages) ---
  const fromSettings = (event) => {
    const wc = settingsWebContents();
    return Boolean(
      wc &&
        event.sender === wc &&
        event.senderFrame === event.sender.mainFrame &&
        String(event.senderFrame.url).startsWith('file:')
    );
  };
  const fromHostOpsSettings = (event) => !NO_AGENTS && fromSettings(event);
  ipcMain.on('settings-modal-close', (event) => {
    if (fromSettings(event)) closeSettings();
  });
  // --- À propos de Lasco (Desktop modal only) ---
  const fromAbout = (event) => {
    const wc = aboutWebContents();
    return Boolean(
      wc &&
        event.sender === wc &&
        event.senderFrame === event.sender.mainFrame &&
        String(event.senderFrame.url).startsWith('file:')
    );
  };
  ipcMain.on('about-modal-close', (event) => {
    if (fromAbout(event)) closeAbout();
  });
  ipcMain.handle('about-modal-info', (event) => (fromAbout(event) ? aboutInfo() : null));
  ipcMain.handle('about-modal-copy', (event) => {
    if (!fromAbout(event)) return false;
    clipboard.writeText(aboutInfo().versionText);
    return true;
  });
  ipcMain.on('about-modal-open', (event, target) => {
    if (!fromAbout(event)) return;
    if (target === 'website') {
      shell.openExternal('https://lascoapp.com');
    } else if (target === 'updates') {
      closeAbout();
      openSettings('updates');
    }
  });
  ipcMain.handle('settings-modal-state', (event) => {
    if (!fromSettings(event)) return null;
    const settings = getSettings();
    let hostOps = null;
    if (!NO_AGENTS) {
      ensureHostOps();
      hostOps = {
        enabled: hostOpsStore.isEnabled(),
        shellEnabled: hostOpsStore.isShellEnabled(),
        codeEnabled: hostOpsStore.isCodeEnabled(),
        harnessEnabled: hostOpsStore.isHarnessEnabled(),
        grants: hostOpsStore.listGrants(),
        journal: hostOpsJournal.list(),
      };
    }
    return {
      general: {
        themeSource: settings.themeSource,
        openLinksInApp: settings.openLinksInApp,
        defaultBrowser: defaultBrowserSnapshot(app),
        // Background mode needs the menu bar icon (macOS).
        backgroundAvailable: Boolean(trayController),
        keepInBackground: settings.keepInBackground,
        safeBrowsingEnabled: settings.safeBrowsingEnabled !== false,
        pictureInPictureAuto: settings.pictureInPictureAuto !== false,
        httpsFirstEnabled: settings.httpsFirstEnabled !== false,
        loginItem: loginItemSnapshot(),
        shortcuts: shortcutsSnapshot(),
      },
      appearance: browserThemesStateForSettings(),
      update: buildUpdateSnapshot(),
      driveSync: driveSyncSettingsState(getDriveSyncStore(), getDriveOnDemand()),
      searchEngines: getSearchEngineStore().list(),
      sitePermissions: sitePermissionsSettingsState(),
      tabSleep: {
        minutes: settings.tabSleepMinutes,
        choices: TAB_SLEEP_DELAY_CHOICES,
        neverSites: settings.tabSleepNeverSites || [],
        maxLive: settings.tabSleepMaxLive,
        maxLiveChoices: TAB_SLEEP_MAX_LIVE_CHOICES,
        sleepPinned: settings.tabSleepPinned === true,
        // LASCO_TAB_SLEEP_MS (développement) remplace le délai choisi.
        overrideMs: Number(process.env.LASCO_TAB_SLEEP_MS) > 0 ? resolveTabSleepDelayMs(settings) : null,
      },
      adblock: adblockSettingsState(),
      downloads: {
        directory: downloadsDirectory(),
        isDefault: !settings.downloadsDirectory || downloadsDirectory() !== settings.downloadsDirectory,
        askWhere: settings.downloadsAskWhere === true,
      },
      hostOps,
    };
  });
  ipcMain.handle('settings-modal-set-theme', (event, value) => {
    if (!fromSettings(event) || !THEME_SOURCES.includes(value)) return false;
    getSettingsStore().set({ themeSource: value });
    nativeTheme.themeSource = value;
    return true;
  });
  // Réglages > Général > Apparence : thème du profil de la fenêtre principale (docs/themes.md).
  ipcMain.handle('settings-modal-set-browser-theme', (event, choice) => {
    if (!fromSettings(event) || VM_MODE) return { ok: false, error: 'forbidden' };
    const wiring = getExtensionsWiring();
    return wiring.themes.setChoice(wiring.mainProfileId(), choice);
  });
  ipcMain.handle('settings-modal-uninstall-browser-theme', (event, id) => {
    if (!fromSettings(event) || VM_MODE) return { ok: false, error: 'forbidden' };
    const wiring = getExtensionsWiring();
    return wiring.themes.uninstall(wiring.mainProfileId(), id);
  });
  ipcMain.handle('settings-modal-open-theme-store', (event) => {
    if (!fromSettings(event) || VM_MODE) return { ok: false, error: 'forbidden' };
    const opened = openExternalAsBrowserTab(CHROME_WEB_STORE_THEMES_URL, mainPortalWindow());
    if (opened) {
      closeSettings();
      const win = mainPortalWindow();
      if (win && !win.isDestroyed()) win.focus();
    }
    return { ok: opened };
  });
  ipcMain.handle('settings-modal-set-open-links', (event, enabled) => {
    if (!fromSettings(event) || typeof enabled !== 'boolean') return false;
    const next = getSettingsStore().set({ openLinksInApp: enabled });
    registerLascoProtocolClient();
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('settings-changed', next);
    }
    return true;
  });
  ipcMain.handle('settings-modal-set-default-browser', (event) => {
    if (!fromSettings(event)) return false;
    return setAsDefaultBrowser(app);
  });
  ipcMain.handle('settings-modal-set-keep-in-background', (event, enabled) => {
    if (!fromSettings(event) || typeof enabled !== 'boolean') return false;
    getSettingsStore().set({ keepInBackground: enabled });
    return true;
  });
  // Réglages > Général > Sécurité (docs/safe-browsing.md).
  ipcMain.handle('settings-modal-set-safe-browsing', (event, enabled) => {
    if (!fromSettings(event) || typeof enabled !== 'boolean') return false;
    getSettingsStore().set({ safeBrowsingEnabled: enabled });
    if (enabled) void getSafeBrowsing().update();
    return true;
  });
  ipcMain.handle('settings-modal-set-https-first', (event, enabled) => {
    if (!fromSettings(event) || typeof enabled !== 'boolean') return false;
    getSettingsStore().set({ httpsFirstEnabled: enabled });
    return true;
  });
  // Réglages > Général > Incrustation automatique (docs/picture-in-picture.md).
  ipcMain.handle('settings-modal-set-pip-auto', (event, enabled) => {
    if (!fromSettings(event) || typeof enabled !== 'boolean') return false;
    getSettingsStore().set({ pictureInPictureAuto: enabled });
    return true;
  });
  ipcMain.handle('settings-modal-set-open-at-login', (event, enabled) => {
    if (!fromSettings(event) || typeof enabled !== 'boolean' || !loginItemSnapshot().available) return false;
    try {
      setOpenAtLogin(enabled);
    } catch (err) {
      console.warn('[login-item] write failed:', err && err.message);
      return false;
    }
    return true;
  });
  // macOS 13+: the login item may wait for approval in Réglages Système > Général > Ouverture.
  // Réglages > Général > Importer depuis un autre navigateur : l'assistant vit dans le portail.
  ipcMain.handle('settings-modal-open-browser-import', (event) => {
    if (!fromSettings(event)) return { ok: false, error: 'forbidden' };
    const win = mainPortalWindow();
    if (!win || win.isDestroyed()) return { ok: false, error: 'no-window' };
    win.webContents.send('browser-import-open');
    closeSettings();
    if (!win.isDestroyed()) win.focus();
    return { ok: true };
  });
  ipcMain.handle('settings-modal-open-login-items', (event) => {
    if (!fromSettings(event) || process.platform !== 'darwin') return false;
    void shell.openExternal('x-apple.systempreferences:com.apple.LoginItems-Settings.extension');
    return true;
  });
  // Recording a shortcut: global shortcuts released so the keys reach the Réglages page.
  ipcMain.handle('settings-modal-shortcut-recording', (event, recording) => {
    if (!fromSettings(event) || typeof recording !== 'boolean') return false;
    if (recording) suspendGlobalShortcuts();
    else resumeGlobalShortcuts();
    return true;
  });
  /**
   * value: the recorded keystroke `{ code, ctrlKey, altKey, shiftKey, metaKey }`, '' to turn off,
   * null for the default. The accelerator is built and checked here, never taken from the page.
   */
  ipcMain.handle('settings-modal-set-shortcut', (event, id, value) => {
    if (!fromSettings(event)) return { ok: false, error: 'forbidden' };
    if (!activeShortcutIds().includes(id)) return { ok: false, error: 'invalid' };
    let next = value;
    if (value && typeof value === 'object') {
      const keystroke = acceleratorFromKeyEvent({
        code: value.code,
        ctrlKey: value.ctrlKey === true,
        altKey: value.altKey === true,
        shiftKey: value.shiftKey === true,
        metaKey: value.metaKey === true,
      });
      if (keystroke.error) return { ok: false, error: keystroke.error };
      next = keystroke.accelerator;
    } else if (!(value === null || value === '')) {
      return { ok: false, error: 'invalid' };
    }
    const result = updateShortcut(getSettings().shortcuts, id, next);
    if (!result.ok) return result;
    getSettingsStore().set({ shortcuts: result.shortcuts });
    shortcutsSuspended = false;
    applyGlobalShortcuts();
    if (shortcutStatus[id] === 'unavailable') return { ok: false, error: 'unavailable', saved: true };
    return { ok: true };
  });
  // Réglages > Téléchargements (docs/downloads.md) : le dossier ne se choisit jamais depuis la page.
  ipcMain.handle('settings-modal-downloads-choose', async (event) => {
    if (!fromSettings(event)) return { ok: false };
    const win = settingsSurface && settingsSurface.window ? settingsSurface.window : mainPortalWindow();
    const options = {
      title: 'Dossier des téléchargements',
      buttonLabel: 'Choisir',
      defaultPath: downloadsDirectory(),
      properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
    };
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const picked = res.canceled || !res.filePaths ? null : res.filePaths[0];
    if (!picked) return { ok: false, cancelled: true };
    try {
      fs.accessSync(picked, fs.constants.W_OK);
    } catch (_) {
      return { ok: false, error: 'not-writable' };
    }
    getSettingsStore().set({ downloadsDirectory: picked === app.getPath('downloads') ? null : picked });
    return { ok: true };
  });
  ipcMain.handle('settings-modal-downloads-reset', (event) => {
    if (!fromSettings(event)) return false;
    getSettingsStore().set({ downloadsDirectory: null });
    return true;
  });
  ipcMain.handle('settings-modal-downloads-open', (event) => {
    if (!fromSettings(event)) return false;
    void shell.openPath(downloadsDirectory());
    return true;
  });
  ipcMain.handle('settings-modal-downloads-set-ask', (event, value) => {
    if (!fromSettings(event) || typeof value !== 'boolean') return false;
    getSettingsStore().set({ downloadsAskWhere: value });
    return true;
  });
  // Réglages > Bloqueur de pubs (docs/adblock.md).
  ipcMain.handle('settings-modal-adblock-set-enabled', (event, enabled) => {
    if (!fromSettings(event) || typeof enabled !== 'boolean') return { ok: false, error: 'forbidden' };
    return { ok: sharedAdblock().settings.setEnabled(enabled) };
  });
  ipcMain.handle('settings-modal-adblock-set-site', (event, origin, enabled) => {
    if (!fromSettings(event) || typeof origin !== 'string' || siteOrigin(origin) !== origin) {
      return { ok: false, error: 'forbidden' };
    }
    if (typeof enabled !== 'boolean') return { ok: false, error: 'invalid-value' };
    return { ok: sharedAdblock().settings.setSiteAllowed(origin, !enabled) };
  });
  // Réglages > Autorisations des sites (docs/site-permissions.md).
  ipcMain.handle('settings-modal-site-set-default', (event, permission, value) => {
    if (!fromSettings(event)) return { ok: false, error: 'forbidden' };
    return { ok: activeSitePermissions().setDefault(permission, value) };
  });
  ipcMain.handle('settings-modal-site-set', (event, origin, permission, decision) => {
    if (!fromSettings(event) || typeof origin !== 'string' || siteOrigin(origin) !== origin) {
      return { ok: false, error: 'forbidden' };
    }
    const next = decision === 'ask' || decision === null ? null : decision;
    return { ok: activeSitePermissions().set(origin, permission, next) };
  });
  ipcMain.handle('settings-modal-site-remove', (event, origin) => {
    if (!fromSettings(event) || typeof origin !== 'string' || siteOrigin(origin) !== origin) {
      return { ok: false, error: 'forbidden' };
    }
    activeSitePermissions().clearOrigin(origin);
    return { ok: true };
  });
  ipcMain.handle('settings-modal-site-reset-all', async (event) => {
    if (!fromSettings(event)) return { ok: false, error: 'forbidden' };
    const win = settingsSurface && settingsSurface.window ? settingsSurface.window : mainPortalWindow();
    const options = {
      type: 'question',
      message: 'Réinitialiser les autorisations de tous les sites ?',
      detail: 'Les sites vous redemanderont leurs autorisations. Les réglages par défaut ne changent pas.',
      buttons: ['Réinitialiser', 'Annuler'],
      defaultId: 1,
      cancelId: 1,
      destructiveId: 0,
      noLink: true,
    };
    const { response } = win ? await showLascoPrompt(win, options) : await showLascoPrompt(options);
    if (response !== 0) return { ok: false, cancelled: true };
    activeSitePermissions().clear();
    return { ok: true };
  });

  // Réglages > Moteur de recherche (docs/search-engines.md).
  ipcMain.handle('settings-modal-search-set-default', (event, id) => {
    if (!fromSettings(event)) return { ok: false, error: 'forbidden' };
    return getSearchEngineStore().setDefault(id);
  });
  ipcMain.handle('settings-modal-search-set-auto-discover', (event, enabled) => {
    if (!fromSettings(event)) return { ok: false, error: 'forbidden' };
    return getSearchEngineStore().setAutoDiscover(enabled);
  });
  ipcMain.handle('settings-modal-search-add', (event, fields) => {
    if (!fromSettings(event) || !fields || typeof fields !== 'object') return { ok: false, error: 'forbidden' };
    return getSearchEngineStore().addCustom(fields);
  });
  ipcMain.handle('settings-modal-search-update', (event, id, fields) => {
    if (!fromSettings(event) || !fields || typeof fields !== 'object') return { ok: false, error: 'forbidden' };
    return getSearchEngineStore().update(id, fields);
  });
  ipcMain.handle('settings-modal-search-remove', (event, id) => {
    if (!fromSettings(event)) return { ok: false, error: 'forbidden' };
    return getSearchEngineStore().remove(id);
  });
  ipcMain.handle('settings-modal-search-set-active', (event, id, active) => {
    if (!fromSettings(event)) return { ok: false, error: 'forbidden' };
    return getSearchEngineStore().setActive(id, active);
  });
  ipcMain.handle('settings-modal-update-check', async (event) => {
    if (!fromSettings(event)) return null;
    await checkForUpdates();
    return buildUpdateSnapshot();
  });
  ipcMain.handle('settings-modal-update-install', (event) => {
    if (!fromSettings(event) || updateState.status !== 'downloaded') return false;
    quitAndInstallUpdate();
    return true;
  });
  ipcMain.handle('host-ops-admin-set-shell-enabled', (event, value) => {
    if (!fromHostOpsSettings(event) || typeof value !== 'boolean') return false;
    ensureHostOps();
    return hostOpsStore.setShellEnabled(value);
  });
  ipcMain.handle('host-ops-admin-set-code-enabled', (event, value) => {
    if (!fromHostOpsSettings(event) || typeof value !== 'boolean') return false;
    ensureHostOps();
    return hostOpsStore.setCodeEnabled(value);
  });
  ipcMain.handle('host-ops-admin-set-harness-enabled', (event, value) => {
    if (!fromHostOpsSettings(event) || typeof value !== 'boolean') return false;
    ensureHostOps();
    return hostOpsStore.setHarnessEnabled(value);
  });
  ipcMain.handle('host-ops-admin-set-enabled', (event, value) => {
    if (!fromHostOpsSettings(event) || typeof value !== 'boolean') return false;
    ensureHostOps();
    return hostOpsStore.setEnabled(value);
  });
  ipcMain.handle('host-ops-admin-revoke', (event, id) => {
    if (!fromHostOpsSettings(event) || typeof id !== 'string') return false;
    ensureHostOps();
    return hostOpsStore.revokeGrant(id);
  });

  // Icône de la barre des menus : résumé du portail (cadre principal de la fenêtre principale, origine du portail).
  ipcMain.on('tray-set-state', (event, state) => {
    const frame = event.senderFrame;
    if (!assertFromMainWindow(event) || !frame || frame !== event.sender.mainFrame) return;
    let origin = null;
    try {
      origin = urlOrigin(frame.url);
    } catch {
      return;
    }
    if (origin !== PORTAL_ORIGIN) return;
    trayPortalState = normalizePortalTrayState(state);
    scheduleTrayRefresh();
  });
  ipcMain.on('tray-popover-ready', (event) => trayController && trayController.handleReady(event));
  ipcMain.on('tray-popover-size', (event, height) => trayController && trayController.handleSize(event, height));
  ipcMain.on('tray-popover-action', (event, action) => trayController && trayController.handleAction(event, action));

  ipcMain.handle('lasco-set-badge-count', (event, count) => {
    if (!assertFromMainWindow(event)) return { ok: false, error: 'forbidden' };
    return applyBadgeCount({
      app,
      platform: process.platform,
      getWindow: () => mainWindowRef,
      nativeImage,
      count,
    });
  });
  const openPushNotifications = new Map();
  let pushNotificationFailed = false;
  ipcMain.handle('lasco-notify', (event, payload) => {
    if (!assertFromMainWindow(event)) return { ok: false, error: 'forbidden' };
    return showAgentNotification({
      Notification,
      getWindow: () => BrowserWindow.fromWebContents(event.sender),
      payload,
      openNotifications: openPushNotifications,
      onFailed: () => {
        pushNotificationFailed = true;
      },
    });
  });
  ipcMain.handle('lasco-close-notification', (event, tag) => {
    if (!assertFromMainWindow(event)) return { ok: false, error: 'forbidden' };
    return closeDesktopNotification({ openNotifications: openPushNotifications, tag });
  });
  ipcMain.handle('lasco-notification-permission', (event) => {
    if (!assertFromMainWindow(event)) return { ok: false, state: 'denied' };
    return {
      ok: true,
      state: readNotificationPermission({ Notification, failed: pushNotificationFailed }),
    };
  });
  ipcMain.handle('lasco-open-notification-settings', async (event) => {
    if (!assertFromMainWindow(event)) return { ok: false, error: 'forbidden' };
    const target = notificationSettingsTarget(process.platform);
    if (!target) return { ok: false, error: 'unsupported' };
    await shell.openExternal(target);
    return { ok: true };
  });

  // The tab strip subscribed to open requests: deliver web links received while
  // the portal was starting (cold start as default browser, page reload).
  ipcMain.on('browser-tab-open-ready', (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    // Portail récent : il adopte les fenêtres filles (`adoptedTabId`, docs/popups.md).
    tabManagerFor(win)?.setAdoptPopups(Boolean(payload && payload.adoptPopups === true));
    if (win === mainPortalWindow()) flushPendingWebUrls();
  });
  // Profils de navigation (docs/browser-profiles.md) : le portail pose le contexte de la fenêtre avant ses onglets.
  ipcMain.handle('browser-profile-set-context', (event, payload) => {
    const entry = portalWindowEntry(BrowserWindow.fromWebContents(event.sender));
    if (!entry || event.sender !== entry.win.webContents) return { ok: false, error: 'forbidden' };
    const next = resolveBrowserContext(payload, { userDataDir: app.getPath('userData') });
    if (!next) return { ok: false, error: 'invalid-context' };
    if (!sameBrowserContext(entry.browserContext, next)) {
      // Autre profil ou autre workspace : les vues de l'ancien contexte disparaissent, le portail recrée ses onglets.
      if (entry.tabManager) {
        if (typeof entry.tabManager.dispose === 'function') entry.tabManager.dispose();
        else entry.tabManager.destroyAll();
        entry.tabManager = null;
      }
      entry.browserContext = next;
      // Apparence par profil (docs/themes.md) : la coquille relit celle du nouveau profil.
      if (!entry.win.isDestroyed()) entry.win.webContents.send(THEMES_CHANGE_CHANNEL, { profileId: next.profileId });
      if (extensionsWiring) extensionsWiring.syncWindowMaterial(entry);
    }
    return { ok: true, profileId: next.profileId, workspace: next.workspace };
  });
  ipcMain.handle('browser-profile-get-context', (event) => {
    const entry = portalWindowEntry(BrowserWindow.fromWebContents(event.sender));
    if (!entry) return { ok: false, error: 'forbidden' };
    const ctx = entry.browserContext;
    return { ok: true, profileId: ctx ? ctx.profileId : null, workspace: ctx ? ctx.workspace : null };
  });
  /** Profil retiré dans le portail : sessions et fichiers de ce profil effacés de cet ordinateur. */
  ipcMain.handle('browser-profile-forget', async (event, payload) => {
    const entry = portalWindowEntry(BrowserWindow.fromWebContents(event.sender));
    if (!entry || event.sender !== entry.win.webContents) return { ok: false, error: 'forbidden' };
    return forgetBrowserProfile(payload || {});
  });

  ipcMain.handle('browser-tab-create', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.create(payload || {});
  });
  ipcMain.handle('browser-tab-navigate', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.navigate(payload || {});
  });
  ipcMain.handle('browser-tab-select', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.select(payload || {});
  });
  ipcMain.handle('browser-tab-hide', (event) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.hide();
  });
  ipcMain.handle('browser-tab-close', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.close(payload || {});
  });
  ipcMain.handle('browser-tab-go-back', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.goBack(payload || {});
  });
  ipcMain.handle('browser-tab-go-forward', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.goForward(payload || {});
  });
  ipcMain.handle('browser-tab-get-history', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.getHistory(payload || {});
  });
  ipcMain.handle('browser-tab-go-to-offset', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.goToOffset(payload || {});
  });
  ipcMain.handle('browser-tab-reload', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.reload(payload || {});
  });
  ipcMain.handle('browser-tab-stop', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.stop(payload || {});
  });
  ipcMain.handle('browser-tab-set-bounds', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    return manager.setBounds(payload || {});
  });
  ipcMain.handle('browser-tab-get-state', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return null;
    return manager.getState(payload || {});
  });
  ipcMain.handle('browser-tab-toolbar-color', (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.webContents !== event.sender) return undefined;
    return tabManagerFor(win)?.getToolbarColor(payload || {});
  });

  ipcMain.handle('browser-tab-show-context-menu', (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    // Fenêtre privée : le menu de ses onglets, sans « Détacher » ni « Rattacher ».
    const entry = portalWindowEntry(win) || (privateWindowEntry(win) && { role: 'private' });
    if (!entry) return { ok: false, error: 'forbidden' };
    const p = payload && typeof payload === 'object' ? payload : {};
    const template = buildTabMenuTemplate({
      tabId: p.tabId,
      actions: resolveWindowMenuActions({
        actions: p.actions,
        windowActions: p.windowActions === true && entry.role !== 'private',
        role: entry.role,
        tabCount: p.tabCount,
      }),
      labels: p.labels,
      tabCount: p.tabCount,
      tabIndex: p.tabIndex,
      onAction: (action) => {
        if (!win.isDestroyed()) {
          win.webContents.send('browser-tab-context-menu-action', { tabId: p.tabId, action });
        }
      },
    });
    if (!template.length) return { ok: false, error: 'invalid-tab' };
    const opts = { window: win };
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
      opts.x = Math.round(p.x);
      opts.y = Math.round(p.y);
    }
    Menu.buildFromTemplate(template).popup(opts);
    return { ok: true };
  });

  const browserTabActions = {
    'browser-tab-zoom': 'zoom',
    'browser-tab-set-muted': 'setMuted',
    'browser-tab-set-pinned': 'setPinned',
    'browser-tab-set-safe-browsing-texts': 'setSafeBrowsingTexts',
    'browser-tab-find': 'findInPage',
    'browser-tab-stop-find': 'stopFindInPage',
    'browser-tab-print': 'print',
    'browser-tab-capture': 'capture',
    'browser-tab-copy-screenshot': 'copyScreenshot',
    'browser-tab-preview': 'preview',
    'browser-tab-open-external': 'openExternal',
    'browser-tab-open-devtools': 'openDevTools',
    'browser-tab-clear-data': 'clearBrowsingData',
    'browser-tab-site-info': 'siteInfo',
    'browser-tab-set-site-permission': 'setSitePermission',
    'browser-tab-reset-site-permissions': 'resetSitePermissions',
    'browser-tab-set-site-adblock': 'setSiteAdblock',
    'browser-history-suggest': 'historySuggest',
    'browser-history-list': 'historyList',
    'browser-history-remove': 'historyRemove',
    'browser-history-clear': 'historyClear',
    'browser-tab-set-overlay': 'setOverlay',
    'browser-tab-agent-action': 'agentAction',
    // Password manager (docs/passwords.md): only the portal window drives it.
    'browser-password-set-enabled': 'passwordSetEnabled',
    'browser-password-set-suggestions': 'passwordSetSuggestions',
    'browser-password-take-capture': 'passwordTakeCapture',
    'browser-password-dismiss-capture': 'passwordDismissCapture',
    'browser-password-fill': 'passwordFill',
    'browser-password-fill-otp': 'passwordFillOneTimeCode',
    // Fournisseur de passkeys des onglets web (docs/passkeys-provider.md).
    'browser-passkey-set-enabled': 'passkeySetEnabled',
    'browser-passkey-respond': 'passkeyRespond',
    // Form autofill (docs/form-autofill.md): the portal pushes the person's profiles.
    'browser-autofill-set-profiles': 'autofillSetProfiles',
    'browser-autofill-fill': 'autofillFill',
    // Cartes bancaires du Coffre (docs/form-autofill.md, « Payment cards »).
    'browser-cards-set': 'cardsSetCards',
    'browser-cards-fill': 'cardsFill',
    // Mode apprentissage du portail (docs/demonstration.md) : gestes des onglets web pendant un enregistrement.
    'browser-demonstration-set-recording': 'demonstrationSetRecording',
    // Onglet piloté par un agent en arrière-plan (docs/agent-tabs.md).
    'browser-tab-set-agent-control': 'setAgentControl',
    // Onglet épinglé : gardé éveillé par l'économiseur de mémoire (docs/many-tabs-perf.md).
    'browser-tab-set-pinned': 'setPinned',
    // Économiseur de mémoire (docs/tab-sleep.md) : mettre un onglet en veille tout de suite.
    'browser-tab-sleep': 'sleep',
    // Incrustation vidéo et fenêtre d'appel (docs/picture-in-picture.md).
    'browser-tab-picture-in-picture': 'pictureInPicture',
  };
  for (const [channel, method] of Object.entries(browserTabActions)) {
    ipcMain.handle(channel, (event, payload) => {
      const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
      if (!manager) return { ok: false, error: 'forbidden' };
      // Fenêtre privée : ni mots de passe, ni saisie automatique, ni agent (docs/private-browsing.md).
      if (manager.isPrivate && isDeniedInPrivate(method)) return { ok: false, error: 'private-window' };
      return manager[method](payload || {});
    });
  }

  // Textes de la barre d'incrustation (docs/picture-in-picture.md) : fenêtre d'un onglet web et pages du
  // portail incrustées (les mêmes pour toutes les fenêtres).
  ipcMain.handle('browser-tab-set-pip-texts', (event, payload) => {
    const manager = tabManagerFor(BrowserWindow.fromWebContents(event.sender));
    if (!manager) return { ok: false, error: 'forbidden' };
    const texts = payload && typeof payload === 'object' ? payload.texts : null;
    if (!manager.isPrivate) portalFloatTexts = normalizePipTexts(texts);
    for (const entry of portalWindows.values()) {
      if (entry.floating) entry.floating.bar.update({ texts: portalFloatTexts });
    }
    return manager.setPictureInPictureTexts({ texts });
  });

  // Économiseur de mémoire : le portail applique le même délai à ses pages (docs/tab-sleep.md).
  ipcMain.handle('browser-tab-sleep-get', (event) => {
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    return { ok: true, ...tabSleepSnapshot() };
  });
  ipcMain.handle('desktop-perf-snapshot', (event) => {
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    try {
      return { ok: true, ...perfSnapshot() };
    } catch (error) {
      return { ok: false, error: 'unavailable' };
    }
  });
  ipcMain.handle('settings-modal-tab-sleep-set-max-live', (event, maxLive) => {
    if (!fromSettings(event) || !TAB_SLEEP_MAX_LIVE_CHOICES.includes(maxLive)) return false;
    getSettingsStore().set({ tabSleepMaxLive: maxLive });
    broadcastTabSleepSettings();
    return true;
  });
  ipcMain.handle('settings-modal-tab-sleep-set-pinned', (event, value) => {
    if (!fromSettings(event) || typeof value !== 'boolean') return false;
    getSettingsStore().set({ tabSleepPinned: value });
    broadcastTabSleepSettings();
    return true;
  });
  ipcMain.handle('browser-tab-sleep-manage', (event) => {
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    openSettings('memory');
    return { ok: true };
  });
  ipcMain.handle('settings-modal-tab-sleep-set-minutes', (event, minutes) => {
    if (!fromSettings(event) || !TAB_SLEEP_DELAY_CHOICES.includes(minutes)) return false;
    getSettingsStore().set({ tabSleepMinutes: minutes });
    broadcastTabSleepSettings();
    return true;
  });
  ipcMain.handle('settings-modal-tab-sleep-add-site', (event, raw) => {
    if (!fromSettings(event)) return { ok: false };
    const host = normalizeSiteHost(raw);
    if (!host) return { ok: false, error: 'invalid-site' };
    const sites = getSettings().tabSleepNeverSites || [];
    if (sites.includes(host)) return { ok: true, host };
    getSettingsStore().set({ tabSleepNeverSites: [...sites, host] });
    broadcastTabSleepSettings();
    return { ok: true, host };
  });
  ipcMain.handle('settings-modal-tab-sleep-remove-site', (event, host) => {
    if (!fromSettings(event) || typeof host !== 'string') return false;
    const sites = (getSettings().tabSleepNeverSites || []).filter((site) => site !== host);
    getSettingsStore().set({ tabSleepNeverSites: sites });
    broadcastTabSleepSettings();
    return true;
  });

  // Barre d'adresse du portail : moteur par défaut et raccourcis des sites (docs/search-engines.md).
  ipcMain.handle('browser-search-engines-get', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!portalWindowEntry(win) && !privateWindowEntry(win)) return { ok: false, error: 'forbidden' };
    return { ok: true, ...getSearchEngineStore().snapshot() };
  });
  ipcMain.handle('browser-search-engines-mark-used', (event, payload) => {
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    return getSearchEngineStore().markUsed(payload && payload.id);
  });
  // Informations du site > « Réglages des autorisations » (docs/site-permissions.md).
  ipcMain.handle('browser-tab-open-site-settings', (event) => {
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    openSettings('sites');
    return { ok: true };
  });
  ipcMain.handle('browser-search-engines-manage', (event) => {
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    openSettings('search');
    return { ok: true };
  });

  // Navigation privée (docs/private-browsing.md) : ouverte depuis le portail (menu ☰) ou une fenêtre privée.
  // Menu ☰ du portail > « Réglages de Lasco… » (Windows et Linux : pas de barre de menus visible).
  ipcMain.handle('app-settings-open', (event, section) => {
    if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
    if (VM_MODE) return { ok: false, error: 'unavailable' };
    openSettings(APP_SETTINGS_SECTIONS.has(section) ? section : 'general');
    return { ok: true };
  });
  // Écran de bienvenue du portail (premier lancement) : état et choix du navigateur par défaut.
  // Même règle que Réglages > Général > Navigateur : macOS seulement, app installée.
  ipcMain.handle('default-browser-get', (event) => {
    if (!downloadsSender(event)) return { available: false, isDefault: false };
    return defaultBrowserSnapshot(app);
  });
  ipcMain.handle('default-browser-set', (event) => {
    if (!downloadsSender(event)) return { ok: false, error: 'forbidden' };
    if (!setAsDefaultBrowser(app)) return { ok: false, error: 'unavailable' };
    return { ok: true, ...defaultBrowserSnapshot(app) };
  });
  ipcMain.handle('private-window-open', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    // Cadre principal d'une fenêtre du portail, à l'origine du portail (même règle que les téléchargements).
    const fromPortal = downloadsSender(event);
    if (!fromPortal && !privateWindowEntry(win)) return { ok: false, error: 'forbidden' };
    return openPrivateWindow(win) ? { ok: true } : { ok: false, error: 'unavailable' };
  });
  // Mode examen sécurisé (docs/exam-mode.md). Ouvert par le portail (cadre principal d'une fenêtre du
  // portail, à l'origine du portail) ; attestation et fin depuis la fenêtre d'examen seulement.
  ipcMain.handle('exam-mode-start', (event, payload) => {
    if (!downloadsSender(event)) return { ok: false, error: 'unavailable' };
    const p = payload && typeof payload === 'object' ? payload : {};
    return getExamMode().start({
      url: typeof p.url === 'string' ? p.url : '',
      challenge: typeof p.challenge === 'string' ? p.challenge : '',
      title: typeof p.title === 'string' ? p.title : '',
    });
  });
  ipcMain.handle('exam-mode-attest', (event, options) => getExamMode().attest(event, options));
  ipcMain.handle('exam-mode-finish', (event) => getExamMode().finish(event));
  ipcMain.handle('private-window-info', (event) => {
    if (!privateWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    return { ok: true, version: app.getVersion(), platform: process.platform };
  });

  // Import from another browser (docs/browser-import.md). Portal windows only.
  registerBrowserImportIpc({
    ipcMain,
    dialog,
    shell,
    home: app.getPath('home'),
    // Historique importé dans le profil de la fenêtre principale (docs/browser-profiles.md).
    history: {
      importEntries: (items) => getBrowserProfileRegistry().storesFor(mainWindowBrowserContext()).history.importEntries(items),
    },
    resolveWindow: (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      return portalWindowEntry(win) ? win : null;
    },
  });

  // Identity check before the portal shows a saved password (docs/passwords.md). Portal windows only.
  const vaultAuth = createVaultAuth({ systemPreferences });
  ipcMain.handle('lasco-vault-verify-user', (event, payload) => {
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    return vaultAuth.verifyUser(payload || {});
  });
  ipcMain.handle('lasco-vault-verify-reset', (event) => {
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    return vaultAuth.reset();
  });
  // Clé du Coffre scellée par le trousseau de l'OS (docs/passkeys-provider.md). Fenêtres du portail seulement.
  const vaultKeys = createVaultKeys({
    safeStorage,
    verifyUser: (payload) => vaultAuth.verifyUser(payload),
    storePath: path.join(app.getPath('userData'), 'vault-keys.json'),
  });
  for (const [channel, method] of Object.entries({
    'lasco-vault-keys-available': 'available',
    'lasco-vault-keys-seal': 'seal',
    'lasco-vault-keys-unseal': 'unseal',
    'lasco-vault-keys-forget': 'forget',
  })) {
    ipcMain.handle(channel, (event, payload) => {
      if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
      return vaultKeys[method](payload || {});
    });
  }

  // Défilement horizontal des onglets web (preload du geste). L'expéditeur est la vue :
  // seul le gestionnaire qui possède l'onglet navigue, et seulement si l'historique le permet.
  ipcMain.on(HISTORY_WHEEL_CHANNEL, (event, payload) => {
    for (const entry of portalWindows.values()) {
      if (entry.tabManager && entry.tabManager.handleHistoryWheel(event, payload)) return;
    }
    for (const entry of privateWindows.values()) {
      if (entry.tabManager && entry.tabManager.handleHistoryWheel(event, payload)) return;
    }
  });
  // Messages of the password runtime of the web pages (password-preload.js). The sender is a
  // web view: it is routed to the tab manager that owns it, never to a portal handler.
  for (const channel of [...PASSWORD_PAGE_CHANNELS, ...FORM_AUTOFILL_PAGE_CHANNELS, ...CARD_PAGE_CHANNELS, ...DEMONSTRATION_PAGE_CHANNELS]) {
    ipcMain.on(channel, (event, payload) => {
      for (const entry of portalWindows.values()) {
        if (entry.tabManager && entry.tabManager.handlePasswordMessage(event, channel, payload)) return;
      }
    });
  }
  // Passkeys des pages web (password-preload.js) : la demande va au gestionnaire qui possède l'onglet. Jamais une
  // fenêtre privée (pas de preload) ; sans gestionnaire, la page garde le WebAuthn de Chromium.
  ipcMain.handle('lasco-pk:request', (event, payload) => {
    for (const entry of portalWindows.values()) {
      const answer = entry.tabManager && entry.tabManager.handlePasskeyRequest(event, payload);
      if (answer) return answer;
    }
    return JSON.stringify({ ok: false, error: 'fallback' });
  });
  ipcMain.on('lasco-pk:abort', (event, payload) => {
    for (const entry of portalWindows.values()) {
      if (entry.tabManager && entry.tabManager.handlePasskeyAbort(event, payload)) return;
    }
  });
  // Autofill popover (Desktop's own `file:` view): routed to the tab manager that drew it.
  ipcMain.on('lasco-pw-popover', (event, payload) => {
    for (const entry of portalWindows.values()) {
      if (entry.tabManager && entry.tabManager.handlePasswordPopoverMessage(event, payload)) return;
    }
  });
}

/**
 * VM mode (docs/vm-mode.md): window with Desktop's browser shell, web tabs, downloads and the control endpoint
 * of the VM's browser daemon. No portal, menu bar icon, update, login item, global shortcut or protocol client.
 */
let vmControl = null;

function vmTabManager() {
  return tabManagerFor(mainPortalWindow());
}

async function vmTabInfo(manager, tabId) {
  const state = manager.stateOf(tabId);
  return {
    tabId,
    url: state ? state.url : '',
    title: state ? state.title : '',
    active: manager.activeTabId() === tabId,
    targetId: await cdpTargetIdOf(manager.webContentsOf(tabId)),
  };
}

/** Wait until the shell has created the tab (its `browser-tab-open-request` handler). */
function waitForVmTab(manager, predicate, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const found = manager.tabIds().find(predicate);
      if (found) return resolve(found);
      if (Date.now() - started > timeoutMs) return resolve(null);
      setTimeout(tick, 50);
    };
    tick();
  });
}

let vmOpenSeq = 0;

async function vmOpenTab({ url, activate }) {
  const win = mainPortalWindow() || showMainWindow();
  const manager = vmTabManager();
  if (!win || !manager) return { ok: false, error: 'no-window' };
  const safe = sanitizeBrowserUrl(url);
  if (!safe) return { ok: false, error: 'invalid-url' };
  vmOpenSeq += 1;
  const tabId = `vm-${Date.now().toString(36)}-${vmOpenSeq}`;
  const created = manager.create({ tabId, url: safe });
  if (!created.ok) return created;
  win.webContents.send('vm-shell-tab-opened', { tabId, url: safe, active: activate });
  if (activate) manager.select({ tabId });
  return { ok: true, ...(await vmTabInfo(manager, tabId)) };
}

async function vmActivateTab(tabId) {
  const win = mainPortalWindow();
  const manager = vmTabManager();
  if (!win || !manager || !manager.has(tabId)) return { ok: false, error: 'unknown-tab' };
  manager.select({ tabId });
  win.webContents.send('vm-shell-tab-activated', { tabId });
  return { ok: true, ...(await vmTabInfo(manager, tabId)) };
}

async function vmActiveTab() {
  const manager = vmTabManager();
  if (!manager) return { ok: false, error: 'no-window' };
  const active = manager.activeTabId();
  if (active && manager.has(active)) return { ok: true, ...(await vmTabInfo(manager, active)) };
  // The shell opens its first tab as soon as it is ready: wait for it rather than opening a second one.
  const existing = manager.tabIds()[0] || (await waitForVmTab(manager, () => true, 3000));
  if (existing) return vmActivateTab(existing);
  // No tab yet: open the home page, a page the daemon can drive.
  return vmOpenTab({ url: vmHomeUrl(), activate: true });
}

async function vmListTabs() {
  const manager = vmTabManager();
  if (!manager) return [];
  return Promise.all(manager.tabIds().map((tabId) => vmTabInfo(manager, tabId)));
}

/** Agents of the portal (executor « Ordinateur Lasco »): same page engine as `browserTabs` on a Mac. */
function vmNavigateTab(tabId, url) {
  const manager = vmTabManager();
  if (!manager || !manager.has(tabId)) return { ok: false, error: 'unknown-tab' };
  const safe = sanitizeBrowserUrl(url);
  if (!safe) return { ok: false, error: 'invalid-url' };
  return manager.navigate({ tabId, url: safe });
}

function vmTabHistory(tabId, action) {
  const manager = vmTabManager();
  if (!manager || !manager.has(tabId)) return { ok: false, error: 'unknown-tab' };
  if (action === 'back') return manager.goBack({ tabId });
  if (action === 'forward') return manager.goForward({ tabId });
  return manager.reload({ tabId });
}

async function vmAgentAction(tabId, payload) {
  const manager = vmTabManager();
  if (!manager || !manager.has(tabId)) return { ok: false, error: 'unknown-tab' };
  return manager.agentAction({ ...payload, tabId });
}

/** First page of the VM browser and of a new tab (`LASCO_VM_HOME_URL`, http(s) only). */
function vmHomeUrl() {
  return sanitizeBrowserUrl(process.env.LASCO_VM_HOME_URL || '') || 'https://www.google.com/';
}

function vmControlTokenPath() {
  return process.env.LASCO_VM_CONTROL_TOKEN_FILE || path.join(app.getPath('userData'), 'vm-control-token');
}

/** Page alone (full screen) or whole browser (above the dock): `LASCO_VM_VIEW_MODE`, then `POST /v1/view`. */
let vmViewMode = viewModeFrom(process.env);

function applyVmViewMode(win = mainPortalWindow()) {
  if (!win || win.isDestroyed()) return;
  const page = vmViewMode === 'page';
  // Full screen covers the dock: the stream shows the page alone, like a tab of the viewer's own browser.
  if (win.isFullScreen() !== page) win.setFullScreen(page);
  if (!page) {
    const bounds = vmWindowBounds();
    if (bounds.width) win.setBounds(bounds);
  }
  if (!win.webContents.isDestroyed()) win.webContents.send('vm-shell-view-mode', { mode: vmViewMode });
}

async function vmSetViewMode(mode) {
  vmViewMode = mode;
  const win = mainPortalWindow();
  if (!win) return { ok: false, error: 'no-window' };
  applyVmViewMode(win);
  return { ok: true, mode: vmViewMode };
}

async function startVmControl() {
  const token = writeControlToken(vmControlTokenPath());
  vmControl = createVmControlServer({
    token,
    port: controlPortFrom(process.env),
    browser: {
      listTabs: vmListTabs,
      openTab: vmOpenTab,
      activateTab: vmActivateTab,
      activeTab: vmActiveTab,
      navigateTab: vmNavigateTab,
      tabHistory: vmTabHistory,
      agentAction: vmAgentAction,
      getViewMode: () => vmViewMode,
      setViewMode: vmSetViewMode,
    },
  });
  try {
    const address = await vmControl.listen();
    console.log(`[vm-mode] control endpoint on ${address.address}:${address.port}`);
  } catch (error) {
    console.error('[vm-mode] control endpoint unavailable:', error && error.message);
    vmControl = null;
  }
}

/** Same channel as the shortcuts typed in a web page (`browser-tab-shortcut`), run by the shell. */
function sendVmShellShortcut(action) {
  const win = mainPortalWindow();
  if (win && !win.webContents.isDestroyed()) win.webContents.send('browser-tab-shortcut', { action });
}

function startVmMode() {
  // Menu bar: Edit (copy / paste) and window commands only, no Réglages.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      {
        label: 'Fichier',
        submenu: [
          { label: 'Nouvel onglet', accelerator: 'CmdOrCtrl+T', click: () => sendVmShellShortcut('new-tab') },
          { label: 'Fermer l’onglet', accelerator: 'CmdOrCtrl+W', click: () => sendVmShellShortcut('close-tab') },
        ],
      },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ])
  );
  getDownloadService().attach(session.fromPartition(BROWSER_PARTITION), 'web');
  getSafeBrowsing().start();
  registerWindowIPC();
  ipcMain.handle('vm-shell-info', (event) => {
    if (!portalWindowEntry(BrowserWindow.fromWebContents(event.sender))) return { ok: false, error: 'forbidden' };
    return {
      ok: true,
      version: app.getVersion(),
      downloadsDirectory: getSettings().downloadsDirectory,
      homeUrl: vmHomeUrl(),
      viewMode: vmViewMode,
      disabled: VM_DISABLED_FEATURES,
    };
  });
  createWindow();
  void startVmControl();
  // Web links on the command line (`lasco-desktop --vm https://…`).
  for (const arg of process.argv.slice(1)) {
    if (classifyIncomingUrl(arg, LASCO_PROTOCOL) === 'web') queueOrOpenWebUrl(arg);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (VM_MODE) {
      const web = argv.find((s) => classifyIncomingUrl(s, LASCO_PROTOCOL) === 'web');
      if (web) queueOrOpenWebUrl(web);
      else showMainWindow();
      return;
    }
    const url = argv.find((s) => classifyIncomingUrl(s, LASCO_PROTOCOL) === 'lasco');
    if (url) handleLascoDeepLink(url);
    else showMainWindow();
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleIncomingUrl(url);
  });

  app.whenReady().then(async () => {
    app.setName('Lasco');
    // Sessions dont les pages sont à Lasco ; toute autre (onglets web, profils, privé) est « web ».
    ipcGate.trustSession(session.defaultSession);
    ipcGate.trustSession(session.fromPartition('persist:portal'));
    // Vues locales de Lasco (réglages, popovers, cartes) : aucune autorisation de site (caméra, position…).
    const localViewPermission = (permission) => permission === 'clipboard-sanitized-write' || permission === 'fullscreen';
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(localViewPermission(permission)));
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => localViewPermission(permission));
    nativeTheme.themeSource = getSettings().themeSource;
    // Passkeys natives (docs/passkeys.md) : seulement avec le profil Associated Domains embarqué.
    configurePlatformPasskeys(app);
    // Bloqueur de pubs (docs/adblock.md) : jamais sur les pages de Lasco (portail, API, connexion).
    sharedAdblock().setProtectedUrlMatcher((url) => isPortalNavigationUrl(url) || isApiHostNavigationUrl(url));
    if (VM_MODE) {
      startVmMode();
      return;
    }
    await activateBundledFront();
    registerLascoProtocolClient();
    installApplicationMenu();

    const coldDeepLink = process.argv.find(
      (a) => typeof a === 'string' && a.startsWith(`${LASCO_PROTOCOL}:`)
    );
    if (coldDeepLink) handleLascoDeepLink(coldDeepLink);

    // Micro, caméra et partage d'écran (voix des agents, appels entre membres) : pages du portail seulement,
    // jamais le partage d'écran depuis la fenêtre d'examen (voir media-permissions.js, docs/screen-sharing.md).
    const isExamContents = (wc) => Boolean(examModeController && examModeController.isExamWebContents(wc));
    installPortalMediaPermissions(session.fromPartition('persist:portal'), {
      isPortalUrl: isPortalNavigationUrl,
      systemPreferences,
      refuseDisplayCapture: isExamContents,
      onMediaGranted: (wc) => portalCallMonitor.mediaGranted(wc),
    });
    installPortalScreenShare(isExamContents);
    // Téléchargements : pages web des onglets et pages du portail (exports CSV, PDF…).
    getBrowserProfileRegistry().attachOnce(session.fromPartition(BROWSER_PARTITION), {
      profileId: 'default',
      partition: BROWSER_PARTITION,
    });
    getDownloadService().attach(session.fromPartition('persist:portal'), 'portal', {
      // Aucun téléchargement depuis la fenêtre d'examen (docs/exam-mode.md).
      refuse: (wc) => Boolean(examModeController && examModeController.isExamWebContents(wc)),
    });
    // Épreuve en cours : une autre fenêtre de Lasco qui prend le focus est masquée, l'épreuve revient devant.
    app.on('browser-window-focus', (_event, win) => {
      if (examModeController && examModeController.isActive()) examModeController.guardFocus(win);
    });
    getSafeBrowsing().start();
    registerWindowIPC();
    setupAutoUpdater();
    nativeTheme.on('updated', updateAllIcons);
    const startHidden = openedAtLoginInBackground();
    getTabModel();
    createWindow({ hidden: startHidden });
    // Opened at login in the menu bar: detached windows come back with the main window.
    if (!startHidden) restoreDetachedTabWindows();
    setupTray();
    // No icon after all (Linux without a system tray): a hidden window could not be reached.
    if (startHidden && !trayController) showMainWindow();
    applyGlobalShortcuts();

    // Dock icon: brings back the main window, hidden or closed (the tray popover is a window too).
    app.on('activate', (_event, hasVisibleWindows) => {
      if (!hasVisibleWindows || !mainPortalWindow()) showMainWindow();
    });
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    // Linux : démonte My Drive à la demande (sinon dossier « déconnecté ») ; Windows : déconnexion.
    if (driveOnDemand && typeof driveOnDemand.shutdown === 'function') void driveOnDemand.shutdown();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    // Épreuve en cours (docs/exam-mode.md) : confirmation d'abord ; « Quitter » ferme seulement l'épreuve.
    if (examModeController && examModeController.interceptQuit(event)) return;
    isQuitting = true;
    if (vmControl) {
      void vmControl.close();
      vmControl = null;
    }
    if (trayController) {
      trayController.destroy();
      trayController = null;
    }
    if (harnessPermissions) harnessPermissions.close();
    if (codeCore) {
      codeCore.terminals.killAll();
      codeCore.watchers.stopAll();
    }
    destroyAllBrowserViews();
    if (tabModel) for (const entry of portalWindows.values()) saveTabWindowBounds(entry);
    if (tabSession) tabSession.flush();
    if (downloadService) downloadService.flush();
    if (searchEngineStore) searchEngineStore.flush();
    if (updateCheckIntervalId) {
      clearInterval(updateCheckIntervalId);
      updateCheckIntervalId = null;
    }
  });
}
