'use strict';

/**
 * Partage d'écran (docs/screen-sharing.md) : `getDisplayMedia()` de Meet, Teams, Zoom web… dans les onglets
 * web, et des appels du portail Lasco (LiveKit, `persist:portal`, pages du portail seulement : `allowRequest`).
 *
 * - Autorisation : Electron 45 envoie la demande au gestionnaire des permissions sous `display-capture`.
 *   Comme Chrome, elle n'est jamais retenue : le choix de l'écran ou de la fenêtre EST le consentement,
 *   demandé à chaque partage. Un site réglé sur « Bloquer » est refusé sans sélecteur.
 * - Choix de la source : le sélecteur de Lasco (screen-share-picker), une petite fenêtre modale, sur toutes
 *   les plateformes. Plus le sélecteur du système sur macOS (`useSystemPicker`) : il recouvrait toute la
 *   fenêtre de Lasco, et le partage d'une fenêtre choisie n'y aboutissait pas.
 * - Jamais sans geste de la personne, jamais pour un cadre détruit, jamais l'audio du système hors Windows.
 */

const { canShareDisplay, pickedStreams } = require('./screen-share-rules');

/**
 * @param {import('electron').Session} targetSession session des onglets web ou du portail
 * @param {object} deps
 * @param {(request: object) => Promise<{ id: string, kind: 'screen' | 'window', audio?: boolean } | null>} deps.pickSource
 * @param {(id: string) => object | null} deps.findSource source desktopCapturer par identifiant
 * @param {string} [deps.platform]
 * @param {(webContents: import('electron').WebContents) => void} [deps.onCaptureStarted]
 * @param {(request: object) => boolean} [deps.allowRequest] règle en plus (portail : pages du portail seulement)
 */
function installScreenShare(targetSession, { pickSource, findSource, platform = process.platform, onCaptureStarted, allowRequest, log = console }) {
  if (!targetSession || typeof targetSession.setDisplayMediaRequestHandler !== 'function') return false;
  const handler = (request, callback) => {
    let answered = false;
    const answer = (streams) => {
      if (answered) return;
      answered = true;
      try {
        callback(streams);
      } catch (error) {
        // Cadre détruit entre la demande et la réponse.
        log.warn('[screen-share] callback failed:', error && error.message ? error.message : error);
      }
    };
    let allowed = canShareDisplay(request);
    if (allowed && typeof allowRequest === 'function') {
      try {
        allowed = Boolean(allowRequest(request));
      } catch (_) {
        allowed = false;
      }
    }
    if (!allowed) {
      answer(null);
      return;
    }
    Promise.resolve()
      .then(() => pickSource(request))
      .then(async (choice) => {
        if (!choice) return answer(null);
        const source = await findSource(choice.id);
        const streams = pickedStreams({ request, choice, source, platform });
        if (streams && typeof onCaptureStarted === 'function' && request.frame) {
          try {
            const wc = require('electron').webContents.fromFrame(request.frame);
            if (wc) onCaptureStarted(wc);
          } catch (_) {
            // jamais bloquant
          }
        }
        answer(streams);
      })
      .catch((error) => {
        log.warn('[screen-share] picker failed:', error && error.message ? error.message : error);
        answer(null);
      });
  };
  // Toujours le sélecteur de Lasco (jamais `useSystemPicker`) : voir l'en-tête.
  targetSession.setDisplayMediaRequestHandler(handler, { useSystemPicker: false });
  return true;
}

module.exports = { installScreenShare };
