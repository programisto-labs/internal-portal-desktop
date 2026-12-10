'use strict';

/**
 * Preload de la fenêtre d'examen (docs/exam-mode.md). La page est une épreuve du portail, sur la session
 * du portail ; seul `examMode` est exposé : attestation, sorties signalées, fin de l'épreuve.
 * Ni onglets, ni opérations sur l'ordinateur, ni Lasco Code, ni Coffre, ni téléchargements, ni agents.
 * Le processus principal revérifie chaque appel (cadre principal de la fenêtre d'examen seulement) et la
 * barrière IPC ne lui ouvre que ces canaux. La clé d'attestation ne quitte jamais le processus principal.
 */
const { contextBridge, ipcRenderer } = require('electron');

const EXAM_WINDOW_ARG = '--lasco-exam-window';
const APP_VERSION_ARG_PREFIX = '--lasco-app-version=';

if (process.argv.includes(EXAM_WINDOW_ARG)) {
  const versionArg = process.argv.find((arg) => arg.startsWith(APP_VERSION_ARG_PREFIX));
  const examMode = Object.freeze({
    active: true,
    platform: process.platform,
    version: versionArg ? versionArg.slice(APP_VERSION_ARG_PREFIX.length) : '',
    /**
     * `() => Promise<{ challenge, proof, version, platform }>` : preuve du défi donné à l'ouverture.
     * `{ challenge }` : un défi neuf du serveur (après un rechargement). Une fois par défi.
     */
    getAttestation: (options) =>
      ipcRenderer.invoke(
        'exam-mode-attest',
        options && typeof options === 'object' && typeof options.challenge === 'string' ? { challenge: options.challenge } : undefined,
      ),
    /** `cb({ type: 'blur' | 'return' | 'hidden', at })` ; renvoie la fonction de désabonnement. */
    onIncident(callback) {
      if (typeof callback !== 'function') throw new TypeError('onIncident requires a function callback.');
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on('exam-mode-incident', handler);
      return () => ipcRenderer.removeListener('exam-mode-incident', handler);
    },
    /** Épreuve rendue : la fenêtre se ferme sans confirmation. */
    finish: () => ipcRenderer.invoke('exam-mode-finish').then(() => undefined),
  });
  contextBridge.exposeInMainWorld('lascoDesktop', Object.freeze({ examMode }));
}
