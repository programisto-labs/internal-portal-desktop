'use strict';

/**
 * Fenêtre d'examen sécurisée (docs/exam-mode.md).
 *
 * Une seule à la fois : plein écran en mode kiosque, au-dessus de tout (niveau `screen-saver`),
 * protégée des captures, sur la session du portail (`persist:portal`, la personne reste connectée),
 * avec son propre preload (`exam-preload.js`) qui n'expose que `examMode`. Jamais dans `portalWindows` :
 * aucun pont du portail ne l'accepte, et la barrière IPC ne lui ouvre que les canaux de l'examen.
 *
 * Pendant l'épreuve : les autres fenêtres de Lasco sont masquées (et remasquées si quelque chose les
 * ramène), le menu de l'app est réduit à Quitter / Édition, les raccourcis globaux sont coupés, le
 * presse-papiers est vidé à l'ouverture et à la fermeture. Les sorties (perte du focus, fenêtre
 * réduite ou masquée, sortie du plein écran) sont signalées à la page.
 *
 * Electron est injecté (tests : scripts/test-exam-mode.js).
 */

const {
  EXAM_WINDOW_CHANNELS,
  EXAM_INCIDENT_CHANNEL,
  validateExamUrl,
  isValidChallenge,
  isAllowedExamNavigation,
  normalizeExamTitle,
  examProof,
  createChallengeLedger,
  examIncident,
  isDevToolsShortcut,
  buildExamMenuTemplate,
} = require('./rules');

/** Lu par exam-preload.js : la page est bien celle de la fenêtre d'examen. */
const EXAM_WINDOW_ARG = '--lasco-exam-window';
const APP_VERSION_ARG_PREFIX = '--lasco-app-version=';

const CONFIRM = Object.freeze({
  message: 'Quitter l’épreuve ?',
  detail: 'Votre sortie sera signalée à la correction. Votre copie déjà enregistrée est conservée.',
  buttons: ['Continuer l’épreuve', 'Quitter'],
});

/**
 * @param {object} deps
 * @param {Function} deps.BrowserWindow
 * @param {{ setApplicationMenu: Function, buildFromTemplate: Function }} deps.Menu
 * @param {{ showMessageBox: Function }} deps.dialog
 * @param {{ clear: Function }} deps.clipboard
 * @param {{ getAllWindows: () => any[] }} [deps.windows] défaut : BrowserWindow.getAllWindows
 * @param {() => string} deps.getPortalOrigin
 * @param {() => string | null} deps.getAttestationKey
 * @param {() => boolean} deps.isAvailable  clé présente, pas en mode VM
 * @param {string} deps.preloadPath
 * @param {string} deps.appVersion
 * @param {string} deps.platform
 * @param {(url: string) => boolean} [deps.isAuthProviderUrl]
 * @param {(url: string) => string | null} [deps.rewriteExternalNavigation]  front embarqué (retour de Microsoft)
 * @param {(win: any, url: string) => void} deps.loadUrl
 * @param {{ restrictWebContents: Function, unrestrictWebContents: Function }} deps.ipcGate
 * @param {() => void} deps.suspendShortcuts
 * @param {() => boolean} [deps.shortcutsSuspended]  déjà coupés avant l'épreuve (Réglages en train d'en enregistrer un)
 * @param {() => void} deps.resumeShortcuts
 * @param {() => void} deps.restoreMenu
 * @param {() => void} deps.focusPortal
 * @param {string | null} [deps.iconPath]
 * @param {() => number} [deps.now]
 * @param {(message: string) => void} [deps.log]
 */
function createExamModeController(deps) {
  const {
    BrowserWindow,
    Menu,
    dialog,
    clipboard,
    getPortalOrigin,
    getAttestationKey,
    isAvailable,
    preloadPath,
    appVersion,
    platform,
    isAuthProviderUrl = () => false,
    rewriteExternalNavigation = () => null,
    loadUrl,
    ipcGate,
    suspendShortcuts = () => undefined,
    shortcutsSuspended = () => false,
    resumeShortcuts = () => undefined,
    restoreMenu = () => undefined,
    focusPortal = () => undefined,
    iconPath = null,
    now = () => Date.now(),
    log = (message) => console.warn(message),
  } = deps;
  const allWindows = () => (deps.windows ? deps.windows.getAllWindows() : BrowserWindow.getAllWindows());
  const isMac = platform === 'darwin';

  /** État de l'épreuve en cours, `null` sans fenêtre d'examen. */
  let current = null;

  const alive = (w) => Boolean(w) && !(typeof w.isDestroyed === 'function' && w.isDestroyed());

  function clearClipboard() {
    try {
      clipboard.clear();
    } catch (_) {
      // Au mieux.
    }
  }

  function sendIncident(type) {
    if (!current || current.confirming || current.allowClose || !alive(current.win)) return;
    // « return » seulement après une sortie (pas au premier focus de la fenêtre).
    if (type === 'return') {
      if (!current.away) return;
      current.away = false;
    } else {
      current.away = true;
    }
    const wc = current.win.webContents;
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
    wc.send(EXAM_INCIDENT_CHANNEL, examIncident(type, now()));
  }

  /** Masque une autre fenêtre de Lasco pendant l'épreuve ; elle revient à la fermeture. */
  function hideOther(win) {
    if (!current || !alive(win) || win === current.win) return;
    if (!current.hidden.has(win)) current.hidden.add(win);
    try {
      win.hide();
    } catch (_) {
      // Fenêtre en cours de fermeture.
    }
  }

  function bringExamForward() {
    if (!current || !alive(current.win)) return;
    const win = current.win;
    if (typeof win.isMinimized === 'function' && win.isMinimized()) win.restore();
    if (typeof win.isVisible === 'function' && !win.isVisible()) win.show();
    win.focus();
  }

  function installExamMenu() {
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildExamMenuTemplate({ isMac, requestClose })));
  }

  /** Fermeture demandée par la personne (bouton, ⌘Q, Quitter) : confirmation d'abord. */
  async function confirmClose() {
    if (!current || current.confirming || current.allowClose || !alive(current.win)) return;
    const state = current;
    state.confirming = true;
    let response = 0;
    try {
      const result = await dialog.showMessageBox(state.win, {
        type: 'warning',
        message: CONFIRM.message,
        detail: CONFIRM.detail,
        buttons: CONFIRM.buttons,
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      response = result && typeof result.response === 'number' ? result.response : 0;
    } catch (_) {
      response = 0;
    } finally {
      state.confirming = false;
    }
    if (current !== state || !alive(state.win)) return;
    if (response === 1) {
      state.allowClose = true;
      state.win.close();
    } else {
      bringExamForward();
    }
  }

  function requestClose() {
    void confirmClose();
  }

  function onClosed(state) {
    if (current !== state) return;
    current = null;
    try {
      ipcGate.unrestrictWebContents(state.webContentsId);
    } catch (_) {
      // Rien à retirer.
    }
    clearClipboard();
    try {
      restoreMenu();
    } catch (error) {
      log(`[exam-mode] menu non rétabli : ${error && error.message}`);
    }
    if (!state.shortcutsWereSuspended) resumeShortcuts();
    for (const win of state.hidden) {
      if (!alive(win)) continue;
      try {
        win.show();
      } catch (_) {
        // Fenêtre fermée entre-temps.
      }
    }
    try {
      focusPortal();
    } catch (_) {
      // Au mieux.
    }
  }

  /** Navigation du cadre principal : épreuves et connexion seulement. */
  function guardNavigation(state, event, url) {
    const local = rewriteExternalNavigation(url);
    if (local && isAllowedExamNavigation(local, { portalOrigin: getPortalOrigin(), examPrefix: state.examPrefix })) {
      event.preventDefault();
      loadUrl(state.win, local);
      return;
    }
    const allowed = isAllowedExamNavigation(url, {
      portalOrigin: getPortalOrigin(),
      examPrefix: state.examPrefix,
      isAuthProviderUrl,
    });
    if (!allowed) {
      event.preventDefault();
      let origin = 'inconnue';
      try {
        origin = new URL(url).origin;
      } catch (_) {
        // Adresse illisible.
      }
      log(`[exam-mode] navigation bloquée (origine ${origin})`);
    }
  }

  /**
   * `examMode.start({ url, challenge, title })` du portail.
   * @returns {{ ok: true } | { ok: false, error: 'busy' | 'invalid-url' | 'unavailable' }}
   */
  function start(payload) {
    if (!isAvailable() || !getAttestationKey()) return { ok: false, error: 'unavailable' };
    if (current && alive(current.win)) {
      bringExamForward();
      return { ok: false, error: 'busy' };
    }
    const p = payload && typeof payload === 'object' ? payload : {};
    const checked = validateExamUrl(p.url, getPortalOrigin());
    if (!checked.ok) return { ok: false, error: 'invalid-url' };
    if (!isValidChallenge(p.challenge)) return { ok: false, error: 'invalid-url' };
    const title = normalizeExamTitle(p.title);
    const preloadArgs = [EXAM_WINDOW_ARG, APP_VERSION_ARG_PREFIX + String(appVersion || '')];

    const win = new BrowserWindow({
      title,
      show: false,
      frame: false,
      kiosk: true,
      fullscreen: true,
      alwaysOnTop: true,
      minimizable: false,
      maximizable: false,
      resizable: false,
      movable: false,
      backgroundColor: '#ffffff',
      ...(iconPath ? { icon: iconPath } : {}),
      webPreferences: {
        preload: preloadPath,
        partition: 'persist:portal',
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        devTools: false,
        backgroundThrottling: false,
        additionalArguments: preloadArgs,
      },
    });
    const wc = win.webContents;
    const state = {
      win,
      webContentsId: wc.id,
      examPrefix: checked.examPrefix,
      challenge: p.challenge,
      ledger: createChallengeLedger(),
      hidden: new Set(),
      allowClose: false,
      confirming: false,
      away: false,
      shortcutsWereSuspended: false,
    };
    current = state;

    // La barrière IPC ne laisse passer que les canaux de l'examen (même session que le portail).
    ipcGate.restrictWebContents(wc.id, EXAM_WINDOW_CHANNELS);

    try {
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      win.setContentProtection(true);
    } catch (error) {
      log(`[exam-mode] réglage de la fenêtre impossible : ${error && error.message}`);
    }

    clearClipboard();
    installExamMenu();
    state.shortcutsWereSuspended = Boolean(shortcutsSuspended());
    suspendShortcuts();
    for (const other of allWindows()) {
      if (other === win || !alive(other)) continue;
      const visible = typeof other.isVisible === 'function' ? other.isVisible() : true;
      const minimized = typeof other.isMinimized === 'function' && other.isMinimized();
      if (visible && !minimized) hideOther(other);
    }

    wc.on('will-navigate', (event, url) => guardNavigation(state, event, url));
    wc.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
      if (isMainFrame === false) return;
      guardNavigation(state, event, url);
    });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('before-input-event', (event, input) => {
      if (isDevToolsShortcut(input, isMac)) event.preventDefault();
    });
    wc.on('devtools-opened', () => {
      try {
        wc.closeDevTools();
      } catch (_) {
        // DevTools coupés par webPreferences.
      }
    });

    win.on('blur', () => sendIncident('blur'));
    win.on('focus', () => sendIncident('return'));
    win.on('minimize', () => {
      sendIncident('hidden');
      setImmediate(bringExamForward);
    });
    win.on('hide', () => {
      if (state.allowClose) return;
      sendIncident('hidden');
      setImmediate(bringExamForward);
    });
    win.on('leave-full-screen', () => {
      if (state.allowClose) return;
      sendIncident('hidden');
      setImmediate(() => {
        if (current === state && alive(win)) {
          win.setKiosk(true);
          bringExamForward();
        }
      });
    });
    win.on('close', (event) => {
      if (state.allowClose) return;
      event.preventDefault();
      void confirmClose();
    });
    win.on('closed', () => onClosed(state));

    win.once('ready-to-show', () => {
      if (!alive(win)) return;
      win.show();
      win.focus();
    });
    loadUrl(win, checked.url);
    return { ok: true };
  }

  /** Message venu du cadre principal de la fenêtre d'examen. */
  function isExamSender(event) {
    if (!current || !alive(current.win) || !event || !event.sender) return false;
    if (event.sender !== current.win.webContents) return false;
    const frame = event.senderFrame;
    return Boolean(frame) && frame === event.sender.mainFrame;
  }

  /**
   * `examMode.getAttestation()` : preuve du défi donné à l'ouverture, ou d'un défi neuf
   * (`{ challenge }`, après un rechargement). Une fois par défi et par fenêtre.
   */
  function attest(event, options) {
    if (!isExamSender(event)) throw new Error('forbidden');
    const key = getAttestationKey();
    if (!key) throw new Error('unavailable');
    const asked = options && typeof options === 'object' && options.challenge !== undefined ? options.challenge : current.challenge;
    if (!isValidChallenge(asked)) throw new Error('invalid-challenge');
    if (!current.ledger.claim(asked)) throw new Error('challenge-used');
    return { challenge: asked, proof: examProof(key, asked), version: appVersion, platform };
  }

  /** `examMode.finish()` : l'épreuve est rendue, la fenêtre se ferme sans confirmation. */
  function finish(event) {
    if (!isExamSender(event)) throw new Error('forbidden');
    const state = current;
    state.allowClose = true;
    setImmediate(() => {
      if (alive(state.win)) state.win.close();
    });
  }

  /**
   * `before-quit` pendant l'épreuve : Lasco ne quitte pas sans la confirmation ; « Quitter » ferme
   * seulement la fenêtre d'examen. Renvoie `true` si le départ a été retenu.
   */
  function interceptQuit(event) {
    if (!current || current.allowClose || !alive(current.win)) return false;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    requestClose();
    return true;
  }

  /** Une autre fenêtre de Lasco prend le focus pendant l'épreuve : masquée, l'examen revient devant. */
  function guardFocus(win) {
    if (!current || !alive(current.win) || win === current.win) return false;
    hideOther(win);
    bringExamForward();
    return true;
  }

  return {
    start,
    attest,
    finish,
    isExamSender,
    interceptQuit,
    guardFocus,
    isActive: () => Boolean(current && alive(current.win)),
    isExamWebContents: (wc) => Boolean(current && wc && current.webContentsId === wc.id),
    focus: bringExamForward,
    requestClose,
  };
}

module.exports = { createExamModeController, CONFIRM, EXAM_WINDOW_ARG };
