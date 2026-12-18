'use strict';

/**
 * Sélecteur de Lasco pour le partage d'écran (docs/screen-sharing.md), sur toutes les plateformes : petite
 * fenêtre modale, écrans et fenêtres avec leur miniature, « Partager » / « Annuler ». Les fenêtres de Lasco
 * lui-même n'y sont jamais (effet miroir). macOS sans l'autorisation « Enregistrement de l'écran » : bandeau et
 * bouton vers les Réglages Système. Une demande à la fois ; la fenêtre se ferme sur un choix, Échap, ou la
 * fermeture de l'onglet.
 */

const path = require('path');
const { BrowserWindow, desktopCapturer, ipcMain, systemPreferences, shell } = require('electron');
const { pickerTexts } = require('./screen-share-texts');
const { shareableSources, needsScreenRecordingPermission, windowNumberOf } = require('./screen-share-rules');

const CHANNEL = 'lasco-screen-share-picker';
const THUMBNAIL = { width: 320, height: 180 };

let current = null;
let ipcInstalled = false;

function installIpc() {
  if (ipcInstalled) return;
  ipcInstalled = true;
  ipcMain.on(CHANNEL, (event, payload) => {
    if (!current || event.sender.id !== current.win.webContents.id) return;
    const action = payload && typeof payload.action === 'string' ? payload.action : '';
    if (action === 'ready') current.send();
    else if (action === 'share') current.finish(payload);
    else if (action === 'cancel') current.finish(null);
    else if (action === 'open-settings') {
      void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    }
  });
}

/** Identifiants de capture des fenêtres de Lasco (principale, d'appel, détachées, sélecteur). */
function ownWindowSourceIds() {
  const ids = [];
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (!win.isDestroyed()) ids.push(win.getMediaSourceId());
    } catch (_) {
      // fenêtre en cours de fermeture
    }
  }
  return ids;
}

async function listSources(thumbnailSize = THUMBNAIL) {
  const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize, fetchWindowIcons: false });
  return shareableSources(sources, { ownSourceIds: ownWindowSourceIds() });
}

function screenRecordingStatus() {
  if (process.platform !== 'darwin') return 'granted';
  try {
    return systemPreferences.getMediaAccessStatus('screen');
  } catch (_) {
    return 'unknown';
  }
}

/**
 * @param {object} options
 * @param {string} options.site hôte qui demande (affiché)
 * @param {boolean} options.audioAvailable case « Partager le son » (Windows)
 * @param {import('electron').BrowserWindow | null} options.parentWindow
 * @param {string} [options.locale]
 * @returns {Promise<{ id: string, kind: 'screen' | 'window', audio: boolean } | null>}
 */
async function openScreenSharePicker({ site, audioAvailable, parentWindow, locale }) {
  installIpc();
  if (current) current.finish(null);
  const sources = await listSources();
  const known = new Map(sources.map((s) => [s.id, s]));
  // Relu après la liste : la première lecture des sources fait poser la question par macOS.
  const needsScreenPermission = needsScreenRecordingPermission(process.platform, screenRecordingStatus());

  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 720,
      height: 520,
      minWidth: 520,
      minHeight: 380,
      show: false,
      modal: Boolean(parentWindow && !parentWindow.isDestroyed()),
      parent: parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: 'Lasco',
      backgroundColor: '#1b1b1d',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, 'screen-share-picker-preload.js'),
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());

    const state = {
      win,
      send() {
        if (win.isDestroyed()) return;
        win.webContents.send(`${CHANNEL}-state`, {
          site,
          audioAvailable,
          needsScreenPermission,
          texts: pickerTexts(locale),
          sources: sources.map((s) => ({
            id: s.id,
            kind: s.id.startsWith('screen:') ? 'screen' : 'window',
            name: s.name,
            thumbnail: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '',
          })),
        });
      },
      finish(payload) {
        if (current !== state) return;
        current = null;
        const id = payload && typeof payload.id === 'string' ? payload.id : '';
        // Seulement une source proposée dans cette fenêtre, jamais un identifiant venu d'ailleurs.
        const choice = id && known.has(id)
          ? { id, kind: id.startsWith('screen:') ? 'screen' : 'window', audio: audioAvailable && payload.audio === true }
          : null;
        resolve(choice);
        if (!win.isDestroyed()) win.close();
      },
    };
    current = state;
    win.on('closed', () => state.finish(null));
    win.once('ready-to-show', () => win.show());
    void win.loadFile(path.join(__dirname, 'screen-share-picker.html'));
  });
}

/**
 * Source desktopCapturer à jour pour un identifiant choisi (relu au moment du partage). Une fenêtre se retrouve par
 * son numéro : l'indice de fin de l'identifiant (`window:<numéro>:<indice>`) peut changer d'une lecture à l'autre.
 */
async function findScreenShareSource(id) {
  const sources = await listSources({ width: 0, height: 0 });
  return findSourceById(sources, id);
}

function findSourceById(sources, id) {
  const exact = sources.find((s) => s.id === id);
  if (exact || !String(id).startsWith('window:')) return exact || null;
  const number = windowNumberOf(id);
  return (number && sources.find((s) => windowNumberOf(s.id) === number)) || null;
}

module.exports = { openScreenSharePicker, findScreenShareSource, findSourceById };
