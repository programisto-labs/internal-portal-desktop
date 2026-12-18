'use strict';

/**
 * Micro, caméra et partage d'écran du portail Lasco : voix des agents (dictée, mode vocal du chat Lasco AI)
 * et appels entre membres (LiveKit : `setCameraEnabled`, `setScreenShareEnabled`).
 *
 * Electron accorde toute permission quand aucune règle n'est posée. Avec l'accès micro et caméra accordé à
 * l'app par macOS, n'importe quelle page aurait donc le micro et la caméra sans rien demander. Règles :
 * - portail Lasco (`persist:portal`, fenêtre principale et fenêtre d'appel) : micro et caméra (`media`)
 *   et partage d'écran (`display-capture`), seulement pour une page du portail ; partage d'écran refusé
 *   dans la fenêtre d'examen (`refuseDisplayCapture`). Choix de l'écran : src/browser-tabs/screen-share.js ;
 * - onglets web du navigateur intégré (`persist:browser-tabs`) : micro et caméra demandés par site
 *   (src/browser-tabs/site-permissions.js, docs/site-permissions.md) ;
 * - autres permissions : inchangées (accordées, comme avant).
 *
 * macOS : la première demande déclenche la boîte système (textes `NSMicrophoneUsageDescription`,
 * `NSCameraUsageDescription`).
 */

const PORTAL_MEDIA_TYPES = new Set(['audio', 'video']);

function requestedMediaTypes(details) {
  return Array.isArray(details && details.mediaTypes) ? details.mediaTypes : [];
}

/** Demande limitée au micro (`mediaTypes` vide = non précisé : refusé). */
function isAudioOnlyRequest(details) {
  const types = requestedMediaTypes(details);
  return types.length > 0 && types.every((type) => type === 'audio');
}

/** Demande de micro et/ou caméra (`mediaTypes` vide = non précisé : refusé). */
function isAudioVideoRequest(details) {
  const types = requestedMediaTypes(details);
  return types.length > 0 && types.every((type) => PORTAL_MEDIA_TYPES.has(type));
}

/** Décision pour une demande `media` du portail : micro et caméra, page du portail seulement. */
function portalMediaAllowed(requestingUrl, details, isPortalUrl) {
  return Boolean(requestingUrl) && isPortalUrl(requestingUrl) && isAudioVideoRequest(details);
}

/** Vérification synchrone (`navigator.permissions`, énumération des micros et caméras) du portail. */
function portalMediaCheckAllowed(requestingOrigin, details, isPortalUrl) {
  if (!requestingOrigin || !isPortalUrl(requestingOrigin)) return false;
  const type = details && details.mediaType;
  return !type || type === 'audio' || type === 'video' || type === 'unknown';
}

/** Accès système à demander (macOS) pour une demande `media` : `microphone`, `camera` ou les deux. */
function systemMediaFor(details) {
  const types = requestedMediaTypes(details);
  const media = [];
  if (types.includes('audio')) media.push('microphone');
  if (types.includes('video')) media.push('camera');
  return media;
}

/**
 * macOS : accès de l'app au micro ou à la caméra (`media` : `microphone` | `camera`), boîte
 * système la première fois. Ailleurs : géré par le système.
 */
async function ensureSystemMediaAccess(systemPreferences, media, platform = process.platform) {
  if (platform !== 'darwin' || !systemPreferences) return true;
  if (media !== 'microphone' && media !== 'camera') return false;
  try {
    const status = systemPreferences.getMediaAccessStatus(media);
    if (status === 'granted') return true;
    if (status === 'denied' || status === 'restricted') return false;
    return await systemPreferences.askForMediaAccess(media);
  } catch (_) {
    return false;
  }
}

/** macOS : accès micro de l'app (boîte système la première fois). Ailleurs : géré par le système. */
function ensureSystemMicrophoneAccess(systemPreferences, platform = process.platform) {
  return ensureSystemMediaAccess(systemPreferences, 'microphone', platform);
}

/** Tous les accès système de la demande, l'un après l'autre (une boîte système à la fois). */
async function ensureSystemAccessFor(systemPreferences, details, platform = process.platform) {
  for (const media of systemMediaFor(details)) {
    if (!(await ensureSystemMediaAccess(systemPreferences, media, platform))) return false;
  }
  return true;
}

/**
 * Page qui demande. L'origine du cadre d'abord : la fenêtre d'appel est ouverte par
 * `window.open('', …)` (URL `about:blank`, origine du portail qui l'a ouverte).
 */
function requestingUrlOf(webContents, details) {
  if (details && typeof details.securityOrigin === 'string' && details.securityOrigin) return details.securityOrigin;
  if (details && typeof details.requestingUrl === 'string' && details.requestingUrl) return details.requestingUrl;
  try {
    return webContents && !webContents.isDestroyed() ? webContents.getURL() : '';
  } catch (_) {
    return '';
  }
}

/**
 * Session du portail : micro, caméra et partage d'écran pour le portail seulement, le reste inchangé.
 * @param {(webContents: import('electron').WebContents) => boolean} [options.refuseDisplayCapture]
 */
function installPortalMediaPermissions(targetSession, { isPortalUrl, systemPreferences, refuseDisplayCapture, onMediaGranted, platform = process.platform }) {
  const displayCaptureAllowed = (webContents, url) => {
    if (!url || !isPortalUrl(url)) return false;
    try {
      return !(typeof refuseDisplayCapture === 'function' && webContents && refuseDisplayCapture(webContents));
    } catch (_) {
      return false;
    }
  };
  targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === 'display-capture') {
      // Jamais retenue : le choix de l'écran ou de la fenêtre est le consentement (docs/screen-sharing.md).
      callback(displayCaptureAllowed(webContents, requestingUrlOf(webContents, details)));
      return;
    }
    if (permission !== 'media') {
      callback(true);
      return;
    }
    if (!portalMediaAllowed(requestingUrlOf(webContents, details), details, isPortalUrl)) {
      callback(false);
      return;
    }
    ensureSystemAccessFor(systemPreferences, details, platform).then(
      (granted) => {
        // Micro ou caméra du portail : un appel commence peut-être (suivi de l'appel, docs/agent-call-window.md).
        if (granted && typeof onMediaGranted === 'function') {
          try {
            onMediaGranted(webContents);
          } catch (_) {
            // jamais bloquant
          }
        }
        callback(granted);
      },
      () => callback(false),
    );
  });
  targetSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (permission === 'display-capture') return displayCaptureAllowed(webContents, requestingOrigin);
    if (permission !== 'media') return true;
    return portalMediaCheckAllowed(requestingOrigin, details, isPortalUrl);
  });
}

module.exports = {
  isAudioOnlyRequest,
  isAudioVideoRequest,
  portalMediaAllowed,
  portalMediaCheckAllowed,
  systemMediaFor,
  ensureSystemMediaAccess,
  ensureSystemMicrophoneAccess,
  ensureSystemAccessFor,
  installPortalMediaPermissions,
};
