'use strict';

/**
 * Essai réel du side panel de l'extension ChatGPT (réseau requis).
 *
 *   npx electron scripts/smoke-side-panel-chatgpt.js
 *
 * Profil temporaire : installe l'extension depuis le Chrome Web Store, ouvre un onglet, clique
 * sur le bouton d'action comme la barre d'outils, et relève les appels au panneau latéral.
 * Écrit le relevé en JSON sur la sortie standard (`SMOKE_RESULT …`).
 */

const { app, BrowserWindow, WebContentsView, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CHATGPT_ID = 'hehggadaopoacecdllhhajmbjkdcmajg';
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-sidepanel-smoke-'));
app.setPath('userData', userData);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const { createExtensionsService } = require('../src/extensions');
  const service = createExtensionsService({
    electron: require('electron'),
    userDataDir: userData,
    chromeVersion: process.versions.chrome,
    isProtectedUrl: () => false,
    protectedOrigins: () => [],
  });
  const browserSession = session.fromPartition('persist:smoke-side-panel');
  const win = new BrowserWindow({ width: 1200, height: 800, show: false });
  const tabs = [];
  const makeTab = (url) => {
    const view = new WebContentsView({ webPreferences: { session: browserSession, sandbox: true, contextIsolation: true } });
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 1200, height: 800 });
    tabs.push(view.webContents);
    service.addTab(browserSession, view.webContents, win);
    if (url) void view.webContents.loadURL(url).catch(() => {});
    return view.webContents;
  };
  const log = [];
  let panel = null;
  const ctx = service.attachSession(browserSession, {
    profileId: 'smoke',
    hooks: {
      createTab: ({ url }) => {
        log.push({ createTab: url });
        return { webContents: makeTab(url), window: win };
      },
      selectTab: () => {},
      removeTab: (wc) => wc.close(),
      createWindow: async () => win,
      isExtensionWindow: () => false,
      windowForWebContents: () => win,
      setExtensionSidePanel: (next, windowId) => {
        panel = next;
        log.push({ setExtensionSidePanel: next ? { extensionId: next.extensionId, url: next.url } : null, windowId });
        return { ok: true };
      },
      getExtensionSidePanel: () => panel,
      clearExtensionSidePanel: () => {
        panel = null;
      },
    },
  });

  // Console des contextes d'extension (service worker compris).
  browserSession.serviceWorkers.on('console-message', (_e, details) => {
    log.push({ sw: details.message.slice(0, 300) });
  });

  const install = await service.installFromStore(ctx, CHATGPT_ID, { consent: false });
  if (process.env.SMOKE_TRACE_STARTUP) {
    // Diagnostic : l'erreur de démarrage du service worker, avalée par l'extension.
    const loaded = browserSession.extensions.getExtension(CHATGPT_ID);
    const file = path.join(loaded.path, 'background.js');
    const src = fs.readFileSync(file, 'utf8').replace(
      'console.error("Chrome extension background startup failed.")',
      'console.error("Chrome extension background startup failed.", String(e && e.stack || e))',
    );
    fs.writeFileSync(file, src);
    browserSession.extensions.removeExtension(CHATGPT_ID);
    await browserSession.extensions.loadExtension(loaded.path, { allowFileAccess: false });
  }
  const page = makeTab('https://example.com/');
  await new Promise((r) => page.once('did-finish-load', r));
  await delay(6000);

  const before = log.length;
  const activate = service.activateAction(ctx, { id: CHATGPT_ID, webContentsId: page.id, anchor: { x: 1100, y: 10, width: 28, height: 28 } });
  await delay(4000);
  const afterFirst = log.slice(before);
  const panelAfterFirst = panel ? { extensionId: panel.extensionId, url: panel.url, visibleOnTab: panel.isVisible(page.id) } : null;

  // Page du panneau, chargée comme le fait l'hôte des onglets (même session).
  let panelPage = null;
  if (panel) {
    const view = new WebContentsView({ webPreferences: { session: browserSession, sandbox: true, contextIsolation: true } });
    win.contentView.addChildView(view);
    view.setBounds({ x: 840, y: 0, width: 360, height: 800 });
    const errors = [];
    view.webContents.on('console-message', (event) => {
      if (event.level === 'error' || event.level === 3) errors.push(String(event.message).slice(0, 300));
    });
    await view.webContents.loadURL(panel.url).catch((e) => errors.push(`load: ${e.message}`));
    await delay(8000);
    panelPage = {
      url: view.webContents.getURL(),
      title: view.webContents.getTitle(),
      text: await view.webContents.executeJavaScript('document.body.innerText.slice(0, 300)').catch((e) => `error: ${e.message}`),
      errors: errors.slice(0, 10),
    };
  }

  const output = {
    panelPage,
    install: install.ok ? 'ok' : install.error,
    sidePanelState: ctx.sidePanel.resolveForTab(CHATGPT_ID, page.id),
    activate,
    afterFirst,
    panelAfterFirst,
    tabs: tabs.map((t) => t.getURL()),
    log: log.slice(0, before),
  };
  process.stdout.write(`SMOKE_RESULT ${JSON.stringify(output, null, 1)}\n`);
  fs.rmSync(userData, { recursive: true, force: true });
  app.exit(0);
});
