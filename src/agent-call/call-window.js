'use strict';

/**
 * Fenêtre d'appel du portail (appel avec un agent ou un membre), comme la fenêtre flottante de Google Meet :
 * le portail l'ouvre par `window.open('', AGENT_CALL_FRAME_NAME)` (bouton « Fenêtre flottante », ou chat masqué
 * pendant l'appel) et y dessine l'appel lui-même (même origine, même JavaScript, portail React).
 *
 * Desktop n'ouvre que ce nom de cadre, et seulement sur une page vide : sans cadre, toujours au premier plan (même
 * au-dessus d'une app en plein écran), en bas à droite de l'écran de la fenêtre principale, fermée avec elle.
 * Electron n'a pas Document Picture-in-Picture : c'est cette fenêtre qui en tient lieu (docs/agent-call-window.md).
 */

const AGENT_CALL_FRAME_NAME = 'lasco-agent-call';
/** Focus de la fenêtre du portail, envoyé à sa page (`lascoDesktop.callWindow.onHostFocusChange`). */
const CALL_HOST_FOCUS_CHANNEL = 'call-window-host-focus';
/** `lascoDesktop.callWindow.isHostFocused()`. */
const CALL_HOST_FOCUSED_INVOKE = 'call-window-host-focused';
const SIZE = { width: 360, height: 560 };
const MIN = { width: 220, height: 140 };
const MARGIN = 24;
/** Garde contre une fenêtre restée vide (docs/agent-call-window.md) : délai avant le premier relevé, rythme, seuil. */
const EMPTY_CHECK = Object.freeze({ graceMs: 4000, intervalMs: 2000, strikes: 3 });
const EMPTY_CHECK_WORLD_ID = 1210;
/** Le portail dessine l'appel dans `[data-agent-call-pip-root]` ; sans lui, tout contenu du document compte. */
const CALL_WINDOW_CONTENT_SCRIPT = `(() => {
  const root = document.querySelector('[data-agent-call-pip-root]');
  if (root) return root.childElementCount > 0;
  return Boolean(document.body && document.body.childElementCount > 0);
})()`;

function isCallWindowRequest({ url, frameName }) {
  return frameName === AGENT_CALL_FRAME_NAME && (!url || url === 'about:blank');
}

/** Coin bas droit de la zone de travail de l'écran de la fenêtre principale. */
function callWindowBounds(screen, parentBounds) {
  const display = parentBounds ? screen.getDisplayMatching(parentBounds) : screen.getPrimaryDisplay();
  const area = display.workArea;
  return {
    width: SIZE.width,
    height: SIZE.height,
    x: Math.round(area.x + area.width - SIZE.width - MARGIN),
    y: Math.round(area.y + area.height - SIZE.height - MARGIN),
  };
}

/**
 * Options de la fenêtre (réponse de `setWindowOpenHandler`). Sur macOS, type `panel` (masque « non-activating
 * panel ») : comme le PiP de Meet, la fenêtre flotte sur tous les bureaux et au-dessus des apps en plein écran, et
 * un clic dessus n'active pas Lasco (la fenêtre principale ne passe pas devant l'app utilisée). Créée cachée puis
 * montrée sans prendre le focus (`showInactive`).
 *
 * `maximizable: true` : le double clic sur le bandeau du haut (zone `-webkit-app-region: drag` du portail) et le
 * bouton vert agrandissent la fenêtre à la zone de travail de son écran, puis la remettent à sa taille et sa place
 * d'avant. C'est le geste natif de macOS (réglage « double-clic sur la barre de titre »), sans code ici : une zone
 * `drag` ne reçoit pas les clics dans la page. `fullscreenable: false` : le bouton vert zoome, jamais de plein
 * écran natif (un espace à part). Sous Windows, la zone `drag` vaut barre de titre : même double clic.
 */
function callWindowOptions(screen, parentBounds, platform = process.platform) {
  return {
    ...(platform === 'darwin' ? { type: 'panel' } : {}),
    ...callWindowBounds(screen, parentBounds),
    minWidth: MIN.width,
    minHeight: MIN.height,
    frame: false,
    titleBarStyle: 'hidden',
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: true,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: true,
    roundedCorners: true,
    backgroundColor: '#0b0b0f',
    show: false,
  };
}

/** Relevés de suite sans contenu : la fenêtre est fermée au seuil (`EMPTY_CHECK.strikes`). */
function nextEmptyStrikes(strikes, hasContent) {
  return hasContent === true ? 0 : strikes + 1;
}

/**
 * Une fenêtre d'appel ne montre que ce que le portail y dessine. S'il n'y dessine rien (il a ouvert la fenêtre puis
 * remis l'appel dans la page, sa page s'est rechargée, son rendu a planté), elle resterait noire, avec seulement ses
 * boutons de fenêtre : elle est fermée. Le portail le voit (`closed`) et garde l'appel dans la page.
 */
function closeWhenEmpty(child, { timers = { setTimeout, clearTimeout, setInterval, clearInterval }, check = EMPTY_CHECK } = {}) {
  let strikes = 0;
  let interval = null;
  let busy = false;
  const stopChecks = () => {
    if (interval) timers.clearInterval(interval);
    interval = null;
  };
  const close = () => {
    stopChecks();
    if (!child.isDestroyed()) child.destroy();
  };
  const hasContent = async () => {
    const wc = child.webContents;
    if (!wc || wc.isDestroyed()) return false;
    try {
      const result = await wc.executeJavaScriptInIsolatedWorld(EMPTY_CHECK_WORLD_ID, [{ code: CALL_WINDOW_CONTENT_SCRIPT }]);
      return result === true;
    } catch (_) {
      return null; // relevé impossible (chargement) : ni plein ni vide
    }
  };
  const runCheck = async () => {
    if (busy || child.isDestroyed()) return;
    busy = true;
    try {
      const content = await hasContent();
      if (content === null) return;
      strikes = nextEmptyStrikes(strikes, content);
      if (strikes >= check.strikes) close();
    } finally {
      busy = false;
    }
  };
  const unref = (handle) => {
    if (handle && typeof handle.unref === 'function') handle.unref();
    return handle;
  };
  const start = unref(timers.setTimeout(() => {
    if (child.isDestroyed()) return;
    void runCheck();
    interval = unref(timers.setInterval(() => {
      if (child.isDestroyed()) stopChecks();
      else void runCheck();
    }, check.intervalMs));
  }, check.graceMs));
  child.once('closed', () => {
    if (typeof timers.clearTimeout === 'function') timers.clearTimeout(start);
    stopChecks();
  });
  // Le rendu de la page a disparu : la fenêtre n'a plus rien à montrer.
  if (child.webContents) child.webContents.once('render-process-gone', close);
  return { runCheck, close };
}

/**
 * Branche la fenêtre d'appel sur la fenêtre principale : seul ce nom de cadre est autorisé (le reste suit le
 * gestionnaire habituel), niveau « flottant » sur tous les bureaux, fermée avec la fenêtre principale.
 * `onCallWindow(child)` : fenêtre créée (suivi de l'appel, docs/agent-call-window.md).
 */
function wireCallWindow(win, screen, { onCallWindow, emptyCheck = closeWhenEmpty } = {}) {
  // Focus de la fenêtre elle-même (pas d'une vue native à l'intérieur) : le portail ouvre la fenêtre d'appel quand
  // la personne part dans une autre app ou une autre fenêtre, comme Meet (docs/agent-call-window.md).
  const sendFocus = (focused) => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(CALL_HOST_FOCUS_CHANNEL, { focused });
  };
  win.on('focus', () => sendFocus(true));
  win.on('blur', () => sendFocus(false));
  win.webContents.on('did-create-window', (child, details) => {
    if (details.frameName !== AGENT_CALL_FRAME_NAME) return;
    child.setAlwaysOnTop(true, 'floating');
    if (typeof child.setVisibleOnAllWorkspaces === 'function') {
      // skipTransformProcessType : sans lui, Electron fait passer Lasco en app « accessoire » (sans Dock) le temps
      // de l'appel ; macOS masque alors ses fenêtres et la fenêtre principale en plein écran quitte son espace :
      // la fenêtre d'appel semble avoir remplacé Lasco, alors qu'elle doit s'ajouter à côté.
      child.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    }
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // Jamais de navigation : la fenêtre ne montre que ce que le portail y dessine.
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    // Montrée sans activer Lasco : la personne reste dans l'app qu'elle utilisait.
    if (!child.isDestroyed() && !child.isVisible()) child.showInactive();
    const closeChild = () => {
      if (!child.isDestroyed()) child.destroy();
    };
    win.once('closed', closeChild);
    child.once('closed', () => win.removeListener('closed', closeChild));
    if (typeof emptyCheck === 'function') emptyCheck(child);
    if (typeof onCallWindow === 'function') {
      try {
        onCallWindow(child);
      } catch (_) {
        // jamais bloquant
      }
    }
  });
  return (details) =>
    isCallWindowRequest(details)
      ? {
          action: 'allow',
          overrideBrowserWindowOptions: callWindowOptions(screen, win.isDestroyed() ? null : win.getBounds()),
        }
      : null;
}

/** Réponse à `isHostFocused()` : la fenêtre de la page qui demande a le focus. */
function registerCallWindowIpc(ipcMain, BrowserWindow) {
  ipcMain.handle(CALL_HOST_FOCUSED_INVOKE, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return Boolean(win && !win.isDestroyed() && win.isFocused());
  });
}

module.exports = {
  AGENT_CALL_FRAME_NAME,
  CALL_HOST_FOCUS_CHANNEL,
  CALL_HOST_FOCUSED_INVOKE,
  registerCallWindowIpc,
  isCallWindowRequest,
  callWindowBounds,
  callWindowOptions,
  wireCallWindow,
  closeWhenEmpty,
  nextEmptyStrikes,
  EMPTY_CHECK,
  CALL_WINDOW_CONTENT_SCRIPT,
};
