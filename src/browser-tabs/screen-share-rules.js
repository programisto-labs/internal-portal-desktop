'use strict';

/** Règles pures du partage d'écran (docs/screen-sharing.md), testées sans Electron. */

/** Une demande servie : vidéo demandée, geste de la personne, cadre encore vivant, page https ou locale. */
function canShareDisplay(request) {
  if (!request || typeof request !== 'object') return false;
  if (!request.videoRequested) return false;
  if (!request.userGesture) return false;
  if (!request.frame) return false;
  return isShareableOrigin(request.securityOrigin);
}

function isShareableOrigin(origin) {
  let url;
  try {
    url = new URL(String(origin || ''));
  } catch (_) {
    return false;
  }
  if (url.protocol === 'https:') return true;
  const host = url.hostname;
  return url.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost'));
}

/**
 * Flux rendus au site. Audio du système seulement sur Windows (`loopback`), quand la page l'a demandé et
 * que la personne l'a coché ; macOS et Linux n'ont pas de capture audio par ce chemin.
 */
function pickedStreams({ request, choice, source, platform }) {
  if (!source || !choice || !sameSource(source.id, choice.id)) return null;
  const streams = { video: source };
  if (platform === 'win32' && request && request.audioRequested && choice.audio === true) streams.audio = 'loopback';
  return streams;
}

/**
 * Décision de la permission `display-capture` (gestionnaire des autorisations des sites) : jamais retenue,
 * le sélecteur demande à chaque fois ; un site ou un réglage par défaut sur « Bloquer » est refusé.
 */
function displayCaptureAllowed({ origin, stored, defaultDecision }) {
  if (!origin) return false;
  if (stored === 'block') return false;
  if (defaultDecision === 'block') return false;
  return true;
}

/**
 * Sources proposées dans le sélecteur : jamais une fenêtre de Lasco lui-même (fenêtre principale, fenêtre
 * d'appel, sélecteur). Partager la fenêtre de la réunion la montrerait dans elle-même, à l'infini.
 * `ownSourceIds` : `getMediaSourceId()` des fenêtres de Lasco (`window:<id>:0`).
 */
function shareableSources(sources, { ownSourceIds = [] } = {}) {
  const own = new Set(ownSourceIds.map((id) => windowNumberOf(id)).filter(Boolean));
  return (Array.isArray(sources) ? sources : []).filter((source) => {
    if (!source || typeof source.id !== 'string') return false;
    if (source.id.startsWith('screen:')) return true;
    if (!source.id.startsWith('window:')) return false;
    if (own.has(windowNumberOf(source.id))) return false;
    return true;
  });
}

/** `window:1234:0` → `1234` (l'indice de fin varie selon la façon dont Electron a lu la fenêtre). */
function windowNumberOf(id) {
  const match = /^window:(\d+)(?::|$)/.exec(String(id || ''));
  return match ? match[1] : '';
}

/** Même source : même identifiant, ou même fenêtre (`window:<numéro>:…`) relue sous un autre indice. */
function sameSource(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const n = windowNumberOf(a);
  return Boolean(n) && n === windowNumberOf(b);
}

/** Bandeau « Enregistrement de l'écran » du sélecteur (macOS) : tant que l'autorisation n'est pas accordée. */
function needsScreenRecordingPermission(platform, status) {
  return platform === 'darwin' && status !== 'granted';
}

module.exports = {
  canShareDisplay,
  isShareableOrigin,
  pickedStreams,
  displayCaptureAllowed,
  shareableSources,
  windowNumberOf,
  sameSource,
  needsScreenRecordingPermission,
};
