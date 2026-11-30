'use strict';

/**
 * Retour / avancer au geste, comme Chrome et Brave (docs/shortcuts.md).
 *
 * - macOS : `swipe` sur la BrowserWindow. Le réglage « Balayer entre les pages » doit être
 *   « deux ou trois doigts » pour que cet événement parte. Direction = sens des doigts :
 *   vers la droite → page précédente, vers la gauche → page suivante.
 * - Windows / Linux : `app-command` `browser-backward` / `browser-forward` (bouton retour
 *   d'une souris, et les mêmes commandes sous Linux).
 * - Secours piste tactile : `gestureScrollBegin` / `gestureScrollEnd` (les anciens
 *   `scroll-touch-begin` / `scroll-touch-end`, retirés d'Electron 23) bornent le geste,
 *   et les `wheel` du preload donnent `deltaX` plus le bord de défilement. On ne navigue
 *   qu'en débordement horizontal : un défilement intérieur (carrousel, code) n'est pas un
 *   retour en arrière.
 */

const HISTORY_WHEEL_CHANNEL = 'lasco-nav:wheel';
/** Main → preload : flèche un instant après un `swipe` ou un `app-command`. */
const HISTORY_HINT_CHANNEL = 'lasco-nav:hint';

/** Pixels de débordement horizontal avant de changer de page. */
const OVERSCROLL_THRESHOLD_PX = 90;
/** Fin de geste si plus aucun `wheel` (le `gestureScrollEnd` peut manquer). */
const OVERSCROLL_END_MS = 80;
/** La flèche d'un `swipe` natif ne reste affichée que le temps de ce flash. */
const HISTORY_HINT_MS = 280;
const WHEEL_NOISE_PX = 4;
const WHEEL_CLAMP_PX = 400;

function clampWheel(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  if (n > WHEEL_CLAMP_PX) return WHEEL_CLAMP_PX;
  if (n < -WHEEL_CLAMP_PX) return -WHEEL_CLAMP_PX;
  return n;
}

/**
 * @param {string} direction `left` | `right` | `up` | `down` (événement `swipe`)
 * @returns {'back' | 'forward' | null}
 */
function actionFromSwipe(direction) {
  if (direction === 'right') return 'back';
  if (direction === 'left') return 'forward';
  return null;
}

/**
 * @param {string} command événement `app-command` (déjà normalisé par Electron)
 * @returns {'back' | 'forward' | null}
 */
function actionFromAppCommand(command) {
  if (command === 'browser-backward') return 'back';
  if (command === 'browser-forward') return 'forward';
  return null;
}

function scrollableOverflow(value) {
  return value === 'auto' || value === 'scroll' || value === 'overlay';
}

function isViewportScroller(el) {
  if (typeof document === 'undefined' || !document || !el) return false;
  const scrolling = document.scrollingElement || document.documentElement;
  return el === scrolling || el === document.body || el === document.documentElement;
}

/**
 * L'élément peut encore défiler dans le sens de `deltaX`
 * (positif : vers la droite, `scrollLeft` augmente).
 * @param {Element} el
 * @param {number} deltaX
 */
function elementConsumesHorizontal(el, deltaX) {
  if (!el || el.nodeType !== 1 || !deltaX) return false;
  let style = null;
  try {
    style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  } catch (_) {
    style = null;
  }
  const overflowX = style && style.overflowX;
  const viewport = isViewportScroller(el);
  if (viewport) {
    if (overflowX === 'hidden' || overflowX === 'clip') return false;
  } else if (!scrollableOverflow(overflowX)) {
    return false;
  }
  const max = (Number(el.scrollWidth) || 0) - (Number(el.clientWidth) || 0);
  if (max <= 1) return false;
  const left = Number(el.scrollLeft) || 0;
  if (deltaX > 0) return left < max - 1;
  return left > 1;
}

function elementChain(target, path) {
  if (Array.isArray(path) && path.length) return path;
  const chain = [];
  let node = target;
  if (node && node.nodeType !== 1) node = node.parentElement || null;
  while (node) {
    chain.push(node);
    node = node.parentElement || null;
  }
  return chain;
}

/**
 * Fait d'un `wheel` : amplitudes et bords. `null` si ce n'est pas un défilement
 * horizontal en pixels (molette en « lignes » : ignorée).
 * Le défilement intérieur est signalé par `atStart` / `atEnd` à false.
 * @param {WheelEvent | { deltaX?: number, deltaY?: number, deltaMode?: number, target?: Node, composedPath?: () => Node[] }} event
 */
function describeHorizontalWheel(event) {
  if (!event) return null;
  if (event.deltaMode != null && event.deltaMode !== 0) return null;
  const deltaX = clampWheel(event.deltaX);
  const deltaY = clampWheel(event.deltaY);
  if (Math.abs(deltaX) < 0.5) return null;
  const path = typeof event.composedPath === 'function' ? event.composedPath() : null;
  let consumed = false;
  for (const node of elementChain(event.target, path)) {
    if (elementConsumesHorizontal(node, deltaX)) {
      consumed = true;
      break;
    }
  }
  return {
    deltaX,
    deltaY,
    atStart: deltaX < 0 && !consumed,
    atEnd: deltaX > 0 && !consumed,
  };
}

function createOverscrollTracker({ threshold = OVERSCROLL_THRESHOLD_PX } = {}) {
  let active = false;
  let deltaX = 0;
  let deltaY = 0;
  /** Distance parcourue collé au bord (débordement). */
  let edgeBack = 0;
  let edgeForward = 0;
  /** Distance parcourue alors que la page pouvait encore défiler : ce n'est pas un retour. */
  let consumed = 0;

  function blank() {
    deltaX = 0;
    deltaY = 0;
    edgeBack = 0;
    edgeForward = 0;
    consumed = 0;
  }

  function decide() {
    if (!active) return null;
    if (Math.abs(deltaX) < threshold) return null;
    if (Math.abs(deltaX) <= Math.abs(deltaY)) return null;
    // Un vrai défilement intérieur (carrousel, ligne de code) annule le geste,
    // même s'il finit collé au bord. Le bruit de piste (quelques pixels) non.
    if (consumed > 48) return null;
    if (deltaX < 0 && edgeBack >= threshold) return 'back';
    if (deltaX > 0 && edgeForward >= threshold) return 'forward';
    return null;
  }

  return {
    /** `gestureScrollBegin` / ancien `scroll-touch-begin`. Ne remet pas à zéro un geste déjà en cours. */
    begin() {
      if (active) return;
      active = true;
      blank();
    },
    /**
     * @param {{ deltaX?: number, deltaY?: number, atStart?: boolean, atEnd?: boolean } | null} sample
     */
    wheel(sample) {
      if (!sample) return;
      const dx = clampWheel(sample.deltaX);
      const dy = clampWheel(sample.deltaY);
      if (!dx && !dy) return;
      if (!active) {
        active = true;
        blank();
      }
      deltaX += dx;
      deltaY += dy;
      if (Math.abs(dx) < WHEEL_NOISE_PX) return;
      if (dx < 0 && sample.atStart) edgeBack += -dx;
      else if (dx > 0 && sample.atEnd) edgeForward += dx;
      else consumed += Math.abs(dx);
    },
    /** Aperçu pour la flèche, sans terminer le geste (dès la moitié du seuil). */
    preview() {
      if (!active) return null;
      if (Math.abs(deltaX) <= Math.abs(deltaY)) return null;
      if (consumed > 48) return null;
      const shown = threshold * 0.45;
      let action = null;
      if (deltaX < 0 && edgeBack >= shown) action = 'back';
      else if (deltaX > 0 && edgeForward >= shown) action = 'forward';
      if (!action) return null;
      const along = action === 'back' ? edgeBack : edgeForward;
      return { action, progress: Math.max(0, Math.min(1, along / threshold)) };
    },
    /** `gestureScrollEnd` / ancien `scroll-touch-end`, ou silence des `wheel`. */
    end() {
      const action = decide();
      active = false;
      blank();
      return action;
    },
  };
}

/**
 * Navigation de l'onglet web affiché. `shown: false` : aucun onglet web, la coquille
 * du portail peut reculer dans son historique. On ne navigue que si l'historique le permet.
 * @param {{ action: string | null, shown: boolean, canGoBack: boolean, canGoForward: boolean,
 *   goBack: () => void, goForward: () => void,
 *   cooldown?: { take: (now?: number) => boolean } | null, now?: number }} input
 */
function applyShownHistory(input) {
  const action = input && input.action;
  if (action !== 'back' && action !== 'forward') return { shown: false, navigated: false };
  if (!input.shown) return { shown: false, navigated: false };
  const can = action === 'back' ? Boolean(input.canGoBack) : Boolean(input.canGoForward);
  if (!can) return { shown: true, navigated: false };
  if (input.cooldown && !input.cooldown.take(input.now)) return { shown: true, navigated: false };
  if (action === 'back') input.goBack();
  else input.goForward();
  return { shown: true, navigated: true };
}

function createGestureCooldown(ms = 500) {
  let until = 0;
  return {
    take(now = Date.now()) {
      if (now < until) return false;
      until = now + ms;
      return true;
    },
  };
}

/** Alt+Flèche : le portail mappe déjà ce raccourci sur son historique (onglet du portail). */
function portalHistoryKeyEvents(action) {
  const keyCode = action === 'back' ? 'Left' : action === 'forward' ? 'Right' : null;
  if (!keyCode) return [];
  const modifiers = ['alt'];
  return [
    { type: 'keyDown', keyCode, modifiers },
    { type: 'keyUp', keyCode, modifiers },
  ];
}

/**
 * Preload sandboxé des onglets web : il ne peut pas `require` ce module.
 * Le source est généré depuis les fonctions testées. Il envoie les faits
 * (`deltaX`, bords) ; le processus principal décide.
 */
function buildHistoryGesturePreloadSource() {
  return `'use strict';
const { ipcRenderer } = require('electron');
const WHEEL_CLAMP_PX = ${WHEEL_CLAMP_PX};
const WHEEL_NOISE_PX = ${WHEEL_NOISE_PX};
const OVERSCROLL_THRESHOLD_PX = ${OVERSCROLL_THRESHOLD_PX};
const clampWheel = ${clampWheel.toString()};
const scrollableOverflow = ${scrollableOverflow.toString()};
const isViewportScroller = ${isViewportScroller.toString()};
const elementConsumesHorizontal = ${elementConsumesHorizontal.toString()};
const elementChain = ${elementChain.toString()};
const describeHorizontalWheel = ${describeHorizontalWheel.toString()};
const createOverscrollTracker = ${createOverscrollTracker.toString()};
const CHANNEL = ${JSON.stringify(HISTORY_WHEEL_CHANNEL)};
const HINT = ${JSON.stringify(HISTORY_HINT_CHANNEL)};
const END_MS = ${OVERSCROLL_END_MS};
const HINT_MS = ${HISTORY_HINT_MS};

let hintShadow = null;
let hintHold = null;
function hintNodes() {
  if (hintShadow) return hintShadow;
  const parent = document.documentElement || document.body;
  if (!parent) return null;
  const host = document.createElement('div');
  host.id = 'lasco-history-hint';
  host.setAttribute('aria-hidden', 'true');
  host.setAttribute('style', 'position:fixed;inset:0;pointer-events:none;z-index:2147483646');
  hintShadow = host.attachShadow({ mode: 'closed' });
  hintShadow.innerHTML = '<style>'
    + '.veil{position:fixed;inset:0;pointer-events:none;z-index:2147483646}'
    + '.arrow{position:absolute;top:50%;width:42px;height:42px;margin-top:-21px;border-radius:21px;'
    + 'background:rgba(32,32,32,.72);color:#fff;display:flex;align-items:center;justify-content:center;'
    + 'box-shadow:0 6px 20px rgba(0,0,0,.28);opacity:0;transform:scale(.85);transition:opacity .12s ease,transform .12s ease}'
    + '.arrow.on{opacity:1;transform:scale(1)}'
    + '.arrow.back{left:14px}.arrow.forward{right:14px}'
    + 'svg{width:20px;height:20px;display:block}'
    + '</style>'
    + '<div class="veil">'
    + '<div class="arrow back"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 4 L6.5 10 L12.5 16"/></svg></div>'
    + '<div class="arrow forward"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 4 L13.5 10 L7.5 16"/></svg></div>'
    + '</div>';
  parent.appendChild(host);
  return hintShadow;
}

function setArrow(node, visible, progress) {
  if (!node) return;
  if (!visible) {
    node.classList.remove('on');
    // L'opacité inline écrase la règle CSS opacity:0. Sans ce reset, la pastille reste.
    if (node.style) node.style.opacity = '';
    return;
  }
  node.classList.add('on');
  if (node.style) node.style.opacity = String(0.35 + 0.65 * (Number(progress) || 0));
}

function showHint(action, progress) {
  const shadow = hintNodes();
  if (!shadow) return;
  setArrow(shadow.querySelector('.back'), action === 'back', progress);
  setArrow(shadow.querySelector('.forward'), action === 'forward', progress);
}

function hideHint() {
  if (hintHold) {
    clearTimeout(hintHold);
    hintHold = null;
  }
  if (!hintShadow) return;
  for (const node of hintShadow.querySelectorAll('.arrow')) setArrow(node, false);
}

if (window.top === window) {
  const tracker = createOverscrollTracker();
  let endTimer = null;
  const send = (payload) => {
    try { ipcRenderer.send(CHANNEL, payload); } catch (_) {}
  };
  const dismissHint = () => hideHint();
  window.addEventListener('blur', dismissHint);
  window.addEventListener('pagehide', dismissHint);
  window.addEventListener('popstate', dismissHint);
  const hintRoot = document.documentElement;
  if (hintRoot && typeof hintRoot.addEventListener === 'function') {
    hintRoot.addEventListener('mouseleave', dismissHint);
  }
  window.addEventListener('wheel', (event) => {
    const sample = describeHorizontalWheel(event);
    if (!sample) return;
    tracker.wheel(sample);
    const preview = tracker.preview();
    if (preview) {
      // Un flash de swipe encore en attente ne doit pas effacer la pastille de ce geste.
      if (hintHold) {
        clearTimeout(hintHold);
        hintHold = null;
      }
      showHint(preview.action, preview.progress);
    } else hideHint();
    send({ phase: 'sample', deltaX: sample.deltaX, deltaY: sample.deltaY, atStart: sample.atStart, atEnd: sample.atEnd });
    if (endTimer) clearTimeout(endTimer);
    endTimer = setTimeout(() => {
      endTimer = null;
      hideHint();
      tracker.end();
      send({ phase: 'end' });
    }, END_MS);
  }, { capture: true, passive: true });
  ipcRenderer.on(HINT, (_event, payload) => {
    if (!payload || (payload.action !== 'back' && payload.action !== 'forward')) {
      hideHint();
      return;
    }
    showHint(payload.action, 1);
    if (hintHold) clearTimeout(hintHold);
    hintHold = setTimeout(() => {
      hintHold = null;
      hideHint();
    }, HINT_MS);
  });
}
`;
}

const registeredGesturePartitions = new Set();

/** Écrit le preload et l'enregistre sur la session des onglets web. Idempotent par partition. */
function ensureHistoryGesturePreload(browserSession, partition) {
  const key = String(partition || '');
  if (!browserSession || registeredGesturePartitions.has(key)) return;
  registeredGesturePartitions.add(key);
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const file = path.join(os.tmpdir(), 'lasco-history-gesture-preload.js');
  fs.writeFileSync(file, buildHistoryGesturePreloadSource());
  if (typeof browserSession.registerPreloadScript !== 'function') return;
  try {
    browserSession.registerPreloadScript({ type: 'frame', id: 'lasco-history-gesture', filePath: file });
  } catch (error) {
    console.warn('[browser-tabs] history gesture preload:', error && error.message);
  }
}

module.exports = {
  HISTORY_WHEEL_CHANNEL,
  HISTORY_HINT_CHANNEL,
  OVERSCROLL_THRESHOLD_PX,
  OVERSCROLL_END_MS,
  HISTORY_HINT_MS,
  actionFromSwipe,
  actionFromAppCommand,
  elementConsumesHorizontal,
  describeHorizontalWheel,
  createOverscrollTracker,
  applyShownHistory,
  createGestureCooldown,
  portalHistoryKeyEvents,
  buildHistoryGesturePreloadSource,
  ensureHistoryGesturePreload,
};
