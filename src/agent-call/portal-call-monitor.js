'use strict';

/**
 * Appel du portail en cours (docs/agent-call-window.md, « Pendant un appel ») : réunion LiveKit dans la fenêtre
 * principale ou la fenêtre d'appel. Relevé toutes les 3 s, seulement tant qu'il y a quelque chose à suivre :
 *
 * - `inCall` : la fenêtre principale garde son rythme (`setBackgroundThrottling(false)`) même masquée ou recouverte
 *   par l'app qu'on partage. Ralentie, la page qui fait vivre l'appel (et dessine la fenêtre d'appel) n'avait plus
 *   qu'un minuteur par seconde, puis un par minute.
 * - `sharing` : un partage d'écran du portail est en cours ; la fenêtre d'appel est alors exclue des captures
 *   (`setContentProtection(true)`), sinon partager l'écran qui la contient la montre dans elle-même, à l'infini.
 *
 * Relevé dans un monde isolé (le DOM et les MediaStream sont partagés avec la page, rien n'est exposé à la page) :
 * une piste vivante lue par un élément audio / vidéo, et parmi elles une piste de partage d'écran à nous
 * (`getSettings().displaySurface`, posé seulement sur une capture locale de `getDisplayMedia`).
 */

const PROBE_WORLD_ID = 1209;
const PROBE_INTERVAL_MS = 3000;
/** Partage demandé mais jamais vu dans la page (aperçu masqué) : gardé tant que l'appel vit, au moins 15 s. */
const SHARE_GRACE_MS = 15000;
/** Relevés de suite sans la piste de partage avant de dire le partage fini (une image manquée ne suffit pas). */
const SHARE_MISSES_TO_END = 2;

const PORTAL_CALL_PROBE_SCRIPT = `(() => {
  let live = false;
  let sharing = false;
  for (const el of document.querySelectorAll('video, audio')) {
    let stream = null;
    try { stream = el.srcObject; } catch (_) { stream = null; }
    if (!stream || typeof stream.getTracks !== 'function') continue;
    for (const track of stream.getTracks()) {
      if (track.readyState !== 'live') continue;
      live = true;
      try {
        const settings = typeof track.getSettings === 'function' ? track.getSettings() : null;
        if (track.kind === 'video' && settings && settings.displaySurface) sharing = true;
      } catch (_) {}
    }
  }
  return { live, sharing };
})()`;

/**
 * État du partage d'écran, d'un relevé au suivant.
 * @param {{ active: boolean, since: number, seen: boolean, misses: number }} state
 * @param {{ started?: boolean, probeSharing?: boolean, live?: boolean, callWindowOpen?: boolean, now: number }} input
 */
function nextShareState(state, { started = false, probeSharing = false, live = false, callWindowOpen = false, now }) {
  if (started) return { active: true, since: now, seen: probeSharing, misses: 0 };
  if (!state || !state.active) {
    // Partage vu sans qu'on l'ait vu commencer (relevé lancé après) : suivi quand même.
    return probeSharing ? { active: true, since: now, seen: true, misses: 0 } : idleShareState();
  }
  if (probeSharing) return { ...state, seen: true, misses: 0 };
  if (state.seen) {
    const misses = state.misses + 1;
    return misses >= SHARE_MISSES_TO_END ? idleShareState() : { ...state, misses };
  }
  // Jamais vu dans la page : fini avec l'appel, pas avant le délai de grâce.
  if (now - state.since < SHARE_GRACE_MS || live || callWindowOpen) return state;
  return idleShareState();
}

function idleShareState() {
  return { active: false, since: 0, seen: false, misses: 0 };
}

/**
 * @param {object} deps
 * @param {(state: { inCall: boolean, sharing: boolean }) => void} deps.onChange
 * @param {() => number} [deps.now]
 * @param {typeof setInterval} [deps.setInterval]
 * @param {typeof clearInterval} [deps.clearInterval]
 */
function createPortalCallMonitor({ onChange, now = Date.now, setInterval: every = setInterval, clearInterval: stop = clearInterval, log = console }) {
  /** webContents du portail à relever (fenêtre principale ou d'appel qui a demandé micro, caméra ou écran). */
  const watched = new Map();
  /** Fenêtres d'appel ouvertes (BrowserWindow). */
  const callWindows = new Set();
  let share = idleShareState();
  let live = false;
  let timer = null;
  let ticking = false;
  let last = { inCall: false, sharing: false };

  const state = () => ({ inCall: live || share.active || callWindows.size > 0, sharing: share.active });

  function emit() {
    const next = state();
    if (next.inCall === last.inCall && next.sharing === last.sharing) return;
    last = next;
    try {
      onChange(next);
    } catch (error) {
      log.warn('[portal-call] onChange failed:', error && error.message ? error.message : error);
    }
  }

  function ensureTimer() {
    if (timer) return;
    timer = every(() => void tick(), PROBE_INTERVAL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function stopTimerIfIdle() {
    if (!timer || live || share.active || callWindows.size > 0) return;
    stop(timer);
    timer = null;
    watched.clear();
  }

  function watch(webContents) {
    if (!webContents || typeof webContents.isDestroyed !== 'function' || webContents.isDestroyed()) return;
    if (watched.has(webContents.id)) return;
    watched.set(webContents.id, webContents);
    webContents.once('destroyed', () => watched.delete(webContents.id));
    ensureTimer();
  }

  async function probe(webContents) {
    try {
      const results = await webContents.executeJavaScriptInIsolatedWorld(PROBE_WORLD_ID, [{ code: PORTAL_CALL_PROBE_SCRIPT }]);
      return results && typeof results === 'object' ? results : null;
    } catch (_) {
      return null;
    }
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      let anyLive = false;
      let anySharing = false;
      for (const [id, wc] of [...watched]) {
        if (wc.isDestroyed()) {
          watched.delete(id);
          continue;
        }
        const result = await probe(wc);
        if (result && result.live) anyLive = true;
        if (result && result.sharing) anySharing = true;
      }
      live = anyLive;
      share = nextShareState(share, { probeSharing: anySharing, live, callWindowOpen: callWindows.size > 0, now: now() });
      emit();
      stopTimerIfIdle();
    } finally {
      ticking = false;
    }
  }

  return {
    /** Micro ou caméra accordés à une page du portail : un appel commence peut-être. */
    mediaGranted(webContents) {
      watch(webContents);
    },
    /** Partage d'écran rendu à une page du portail. */
    captureStarted(webContents) {
      watch(webContents);
      share = nextShareState(share, { started: true, now: now() });
      emit();
    },
    /** Fenêtre d'appel ouverte : relevée comme la page qui l'a ouverte, comptée jusqu'à sa fermeture. */
    callWindowOpened(child) {
      if (!child || child.isDestroyed()) return;
      callWindows.add(child);
      child.once('closed', () => {
        callWindows.delete(child);
        emit();
        stopTimerIfIdle();
      });
      watch(child.webContents);
      ensureTimer();
      emit();
    },
    callWindows: () => [...callWindows].filter((w) => !w.isDestroyed()),
    state,
    tick,
  };
}

module.exports = {
  PORTAL_CALL_PROBE_SCRIPT,
  SHARE_GRACE_MS,
  createPortalCallMonitor,
  nextShareState,
};
