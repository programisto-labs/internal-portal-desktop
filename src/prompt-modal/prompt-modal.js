'use strict';

/**
 * Questions de Lasco (autorisations des sites, accès à l'ordinateur, applications externes,
 * confirmations) dessinées par Desktop, dans le style de la fenêtre « À propos » : vue `file:`
 * posée au-dessus de la fenêtre, inaccessible au portail et aux pages web. Remplace
 * `dialog.showMessageBox` : mêmes options, même réponse (`{ response, checkboxChecked }`).
 *
 * Options en plus (ignorées par le dialogue natif) : `primaryId` (bouton plein), `destructiveId`
 * (bouton rouge), `site` (hôte affiché en pastille), `icon` (pictogramme sur l'icône de Lasco).
 * Fenêtre absente, cachée ou réduite : dialogue natif (une modale invisible ne serait jamais vue).
 */

const ICONS = new Set([
  'location',
  'camera',
  'microphone',
  'camera-microphone',
  'notifications',
  'clipboard',
  'midi',
  'idle',
  'windows',
  'files',
  'app',
  'computer',
  'terminal',
  'code',
  'extension',
  'warning',
  'trash',
]);

/** Permission d'un site → pictogramme. */
const PERMISSION_ICONS = {
  geolocation: 'location',
  camera: 'camera',
  microphone: 'microphone',
  notifications: 'notifications',
  'clipboard-read': 'clipboard',
  midi: 'midi',
  midiSysex: 'midi',
  'idle-detection': 'idle',
  'window-management': 'windows',
  fileSystem: 'files',
};

function permissionIcon(permissions) {
  const list = (Array.isArray(permissions) ? permissions : [permissions]).filter(Boolean);
  if (list.includes('camera') && list.includes('microphone')) return 'camera-microphone';
  return PERMISSION_ICONS[list[0]] || null;
}

const MAX_TEXT = 4000;
const MAX_BUTTON = 120;

function text(value, max = MAX_TEXT) {
  if (typeof value !== 'string') return '';
  const clean = value.replace(/\r\n?/g, '\n').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function index(value, length, fallback) {
  return Number.isInteger(value) && value >= 0 && value < length ? value : fallback;
}

/** Options de `showMessageBox` → ce que la modale affiche (textes seulement, jamais de HTML). */
function normalizePromptOptions(options = {}) {
  const labels = (Array.isArray(options.buttons) && options.buttons.length ? options.buttons : ['OK'])
    .map((b) => text(String(b == null ? '' : b), MAX_BUTTON) || 'OK')
    .slice(0, 6);
  const count = labels.length;
  const cancelId = index(options.cancelId, count, count > 1 ? count - 1 : 0);
  const defaultId = index(options.defaultId, count, 0);
  const primaryId = index(options.primaryId, count, -1);
  const destructiveId = index(options.destructiveId, count, -1);
  const buttons = labels.map((label, i) => ({
    label,
    role: i === destructiveId ? 'danger' : i === primaryId ? 'primary' : 'default',
  }));
  const title = text(options.message) || text(options.title) || 'Lasco';
  const detail = text(options.detail);
  const checkboxLabel = text(options.checkboxLabel, 300);
  const icon = ICONS.has(options.icon) ? options.icon : options.type === 'warning' ? 'warning' : null;
  return {
    title,
    detail,
    // Plusieurs lignes (agent, opération, dossiers) : bloc aligné à gauche, plus lisible.
    detailBlock: detail.includes('\n'),
    site: text(options.site, 253),
    icon,
    buttons,
    defaultId,
    cancelId,
    checkbox: checkboxLabel ? { label: checkboxLabel, checked: options.checkboxChecked === true } : null,
  };
}

/**
 * `deps` : `WebContentsView`, `ipcMain`, `dialog`, `htmlPath`, `preloadPath`.
 * Une question à la fois par fenêtre ; les suivantes attendent leur tour.
 */
function createPromptModal({ WebContentsView, ipcMain, dialog, htmlPath, preloadPath }) {
  /** webContents id de la modale → question en cours. */
  const active = new Map();
  /** fenêtre → file des questions (la première est affichée). */
  const queues = new WeakMap();
  let ipcReady = false;

  function entryFor(event) {
    const entry = active.get(event.sender.id);
    if (!entry || entry.webContents !== event.sender) return null;
    if (event.senderFrame !== event.sender.mainFrame) return null;
    if (!String(event.senderFrame.url).startsWith('file:')) return null;
    return entry;
  }

  function installIpc() {
    if (ipcReady) return;
    ipcReady = true;
    ipcMain.handle('prompt-modal-info', (event) => {
      const entry = entryFor(event);
      return entry ? entry.view : null;
    });
    ipcMain.on('prompt-modal-answer', (event, answer) => {
      const entry = entryFor(event);
      if (!entry) return;
      const response = index(answer && answer.response, entry.view.buttons.length, entry.view.cancelId);
      entry.finish({ response, checkboxChecked: Boolean(answer && answer.checkboxChecked) });
    });
  }

  function usable(win) {
    return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
  }

  function nativeFallback(win, options) {
    const clean = { ...options };
    delete clean.primaryId;
    delete clean.destructiveId;
    delete clean.site;
    delete clean.icon;
    return win && !win.isDestroyed() ? dialog.showMessageBox(win, clean) : dialog.showMessageBox(clean);
  }

  function present(win, options, view) {
    return new Promise((resolve) => {
      const surface = new WebContentsView({
        webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
      });
      surface.setBackgroundColor('#00000000');
      const wc = surface.webContents;
      const fit = () => {
        if (win.isDestroyed()) return;
        const [width, height] = win.getContentSize();
        surface.setBounds({ x: 0, y: 0, width, height });
      };
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        active.delete(wc.id);
        if (options.signal) options.signal.removeEventListener('abort', onAbort);
        if (!win.isDestroyed()) {
          win.removeListener('resize', fit);
          win.removeListener('closed', onClosed);
          try {
            win.contentView.removeChildView(surface);
          } catch (_) {
            // déjà retirée
          }
          if (!win.webContents.isDestroyed()) win.webContents.focus();
        }
        if (!wc.isDestroyed()) wc.close();
        resolve(result);
      };
      const cancel = () => finish({ response: view.cancelId, checkboxChecked: false });
      const onAbort = () => cancel();
      const onClosed = () => cancel();
      if (options.signal) {
        if (options.signal.aborted) {
          resolve({ response: view.cancelId, checkboxChecked: false });
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
      active.set(wc.id, { webContents: wc, view, finish });
      // Ajoutée en dernier : au-dessus des onglets web et des Réglages.
      win.contentView.addChildView(surface);
      fit();
      win.on('resize', fit);
      win.once('closed', onClosed);
      wc.on('will-navigate', (e) => e.preventDefault());
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('render-process-gone', cancel);
      wc.once('did-finish-load', () => {
        if (!wc.isDestroyed()) wc.focus();
      });
      wc.loadFile(htmlPath).catch(cancel);
    });
  }

  /** Même signature que `dialog.showMessageBox` : `(win, options)` ou `(options)`. */
  function show(winOrOptions, maybeOptions) {
    const win = maybeOptions === undefined ? null : winOrOptions;
    const options = (maybeOptions === undefined ? winOrOptions : maybeOptions) || {};
    if (!usable(win)) return nativeFallback(win, options);
    installIpc();
    const view = normalizePromptOptions(options);
    const queue = queues.get(win) || Promise.resolve();
    const turn = queue.then(() => {
      if (options.signal && options.signal.aborted) return { response: view.cancelId, checkboxChecked: false };
      // Fenêtre réduite ou cachée pendant l'attente : dialogue natif.
      if (!usable(win)) return nativeFallback(win, options);
      return present(win, options, view);
    });
    queues.set(
      win,
      turn.catch(() => null)
    );
    return turn;
  }

  return { show };
}

let shared = null;

/** Instance de l'app (Electron chargé à la demande : les tests n'en ont pas). */
function lascoPrompt() {
  if (!shared) {
    const path = require('path');
    const { WebContentsView, ipcMain, dialog } = require('electron');
    shared = createPromptModal({
      WebContentsView,
      ipcMain,
      dialog,
      htmlPath: path.join(__dirname, 'prompt.html'),
      preloadPath: path.join(__dirname, 'prompt-preload.js'),
    });
  }
  return shared;
}

/** Remplace `dialog.showMessageBox(win?, options)`. */
function showLascoPrompt(...args) {
  return lascoPrompt().show(...args);
}

module.exports = { normalizePromptOptions, permissionIcon, createPromptModal, showLascoPrompt, ICONS };
