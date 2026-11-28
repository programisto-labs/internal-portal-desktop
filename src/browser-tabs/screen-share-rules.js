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
  if (!source || !choice || source.id !== choice.id) return null;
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

module.exports = { canShareDisplay, isShareableOrigin, pickedStreams, displayCaptureAllowed };
