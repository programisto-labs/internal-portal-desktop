'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  portalMediaAllowed,
  portalMediaCheckAllowed,
  ensureSystemMicrophoneAccess,
  ensureSystemAccessFor,
  systemMediaFor,
  installPortalMediaPermissions,
} = require('../src/media-permissions');

const isPortal = (u) => {
  try {
    return new URL(u).hostname === 'app.lascoapp.com';
  } catch (_) {
    return false;
  }
};

function fakeSession() {
  const handlers = {};
  return {
    handlers,
    setPermissionRequestHandler: (fn) => (handlers.request = fn),
    setPermissionCheckHandler: (fn) => (handlers.check = fn),
  };
}

const ask = (handler, wc, permission, details) =>
  new Promise((resolve) => handler(wc, permission, resolve, details));

describe('media permissions', () => {
  it('portail : micro et caméra, page du portail seulement', () => {
    assert.equal(portalMediaAllowed('https://app.lascoapp.com/w/ai', { mediaTypes: ['audio'] }, isPortal), true);
    assert.equal(portalMediaAllowed('https://app.lascoapp.com/w/ai', { mediaTypes: ['video'] }, isPortal), true);
    assert.equal(portalMediaAllowed('https://app.lascoapp.com/w/ai', { mediaTypes: ['audio', 'video'] }, isPortal), true);
    assert.equal(portalMediaAllowed('https://app.lascoapp.com/w/ai', { mediaTypes: [] }, isPortal), false);
    assert.equal(portalMediaAllowed('https://app.lascoapp.com/w/ai', { mediaTypes: ['video', 'other'] }, isPortal), false);
    assert.equal(portalMediaAllowed('https://evil.example/', { mediaTypes: ['audio'] }, isPortal), false);
    assert.equal(portalMediaAllowed('https://evil.example/', { mediaTypes: ['video'] }, isPortal), false);
    assert.equal(portalMediaAllowed('', { mediaTypes: ['video'] }, isPortal), false);
    assert.equal(portalMediaCheckAllowed('https://app.lascoapp.com', { mediaType: 'audio' }, isPortal), true);
    assert.equal(portalMediaCheckAllowed('https://app.lascoapp.com', { mediaType: 'video' }, isPortal), true);
    assert.equal(portalMediaCheckAllowed('https://evil.example', { mediaType: 'audio' }, isPortal), false);
    assert.equal(portalMediaCheckAllowed('https://evil.example', { mediaType: 'video' }, isPortal), false);
  });

  it('accès système : micro pour l’audio, caméra pour la vidéo, refus si l’un manque', async () => {
    assert.deepEqual(systemMediaFor({ mediaTypes: ['audio'] }), ['microphone']);
    assert.deepEqual(systemMediaFor({ mediaTypes: ['video'] }), ['camera']);
    assert.deepEqual(systemMediaFor({ mediaTypes: ['audio', 'video'] }), ['microphone', 'camera']);
    const asked = [];
    const prefs = (statuses) => ({
      getMediaAccessStatus: (media) => statuses[media],
      askForMediaAccess: async (media) => {
        asked.push(media);
        return true;
      },
    });
    assert.equal(await ensureSystemAccessFor(prefs({ microphone: 'granted', camera: 'not-determined' }), { mediaTypes: ['audio', 'video'] }, 'darwin'), true);
    assert.deepEqual(asked, ['camera']);
    assert.equal(await ensureSystemAccessFor(prefs({ microphone: 'granted', camera: 'denied' }), { mediaTypes: ['audio', 'video'] }, 'darwin'), false);
    assert.equal(await ensureSystemAccessFor(prefs({ microphone: 'granted', camera: 'denied' }), { mediaTypes: ['audio'] }, 'darwin'), true);
    assert.equal(await ensureSystemAccessFor(prefs({ camera: 'denied' }), { mediaTypes: ['video'] }, 'win32'), true);
  });

  it('macOS : demande système si pas encore décidé, refus respecté', async () => {
    const prefs = (status, answer = true) => ({
      getMediaAccessStatus: () => status,
      askForMediaAccess: async () => answer,
    });
    assert.equal(await ensureSystemMicrophoneAccess(prefs('granted'), 'darwin'), true);
    assert.equal(await ensureSystemMicrophoneAccess(prefs('not-determined', true), 'darwin'), true);
    assert.equal(await ensureSystemMicrophoneAccess(prefs('not-determined', false), 'darwin'), false);
    assert.equal(await ensureSystemMicrophoneAccess(prefs('denied'), 'darwin'), false);
    assert.equal(await ensureSystemMicrophoneAccess(prefs('denied'), 'win32'), true);
  });

  it('session du portail : autres permissions inchangées, micro et caméra du portail accordés', async () => {
    const s = fakeSession();
    const asked = [];
    installPortalMediaPermissions(s, {
      isPortalUrl: isPortal,
      platform: 'darwin',
      systemPreferences: {
        getMediaAccessStatus: () => 'not-determined',
        askForMediaAccess: async (media) => {
          asked.push(media);
          return true;
        },
      },
    });
    const wc = { isDestroyed: () => false, getURL: () => 'https://app.lascoapp.com/w/ai' };
    assert.equal(await ask(s.handlers.request, wc, 'notifications', {}), true);
    assert.equal(await ask(s.handlers.request, wc, 'media', { mediaTypes: ['audio'] }), true);
    assert.equal(await ask(s.handlers.request, wc, 'media', { mediaTypes: ['video'] }), true);
    assert.deepEqual(asked, ['microphone', 'camera']);
    assert.equal(s.handlers.check(wc, 'clipboard-read', 'https://app.lascoapp.com', {}), true);
    assert.equal(s.handlers.check(wc, 'media', 'https://app.lascoapp.com', { mediaType: 'video' }), true);
  });

  it('session du portail : micro accordé signalé (suivi de l’appel), jamais un refus', async () => {
    const s = fakeSession();
    const granted = [];
    installPortalMediaPermissions(s, {
      isPortalUrl: isPortal,
      platform: 'darwin',
      onMediaGranted: (wc) => granted.push(wc.id),
      systemPreferences: { getMediaAccessStatus: (m) => (m === 'camera' ? 'denied' : 'granted'), askForMediaAccess: async () => false },
    });
    const wc = { id: 4, isDestroyed: () => false, getURL: () => 'https://app.lascoapp.com/w/ai' };
    assert.equal(await ask(s.handlers.request, wc, 'media', { mediaTypes: ['audio'] }), true);
    assert.equal(await ask(s.handlers.request, wc, 'media', { mediaTypes: ['video'] }), false);
    assert.deepEqual(granted, [4]);
  });

  it('session du portail : caméra refusée hors portail', async () => {
    const s = fakeSession();
    installPortalMediaPermissions(s, {
      isPortalUrl: isPortal,
      systemPreferences: { getMediaAccessStatus: () => 'granted', askForMediaAccess: async () => true },
    });
    const evil = { isDestroyed: () => false, getURL: () => 'https://evil.example/' };
    assert.equal(await ask(s.handlers.request, evil, 'media', { mediaTypes: ['video'] }), false);
    assert.equal(await ask(s.handlers.request, evil, 'media', { mediaTypes: ['audio'] }), false);
    // Cadre tiers dans une page du portail : son origine décide.
    const portal = { isDestroyed: () => false, getURL: () => 'https://app.lascoapp.com/w/ai' };
    assert.equal(
      await ask(s.handlers.request, portal, 'media', { mediaTypes: ['video'], securityOrigin: 'https://evil.example', requestingUrl: 'https://evil.example/x' }),
      false,
    );
    assert.equal(s.handlers.check(evil, 'media', 'https://evil.example', { mediaType: 'video' }), false);
  });

  it('fenêtre d’appel (about:blank ouverte par le portail) : l’origine du portail décide', async () => {
    const s = fakeSession();
    installPortalMediaPermissions(s, {
      isPortalUrl: isPortal,
      systemPreferences: { getMediaAccessStatus: () => 'granted', askForMediaAccess: async () => true },
    });
    const callWindow = { isDestroyed: () => false, getURL: () => 'about:blank' };
    const details = (mediaTypes) => ({ mediaTypes, requestingUrl: 'about:blank', securityOrigin: 'https://app.lascoapp.com' });
    assert.equal(await ask(s.handlers.request, callWindow, 'media', details(['audio', 'video'])), true);
    assert.equal(await ask(s.handlers.request, callWindow, 'display-capture', { requestingUrl: 'about:blank', securityOrigin: 'https://app.lascoapp.com' }), true);
  });

  it('partage d’écran (display-capture) : portail seulement, jamais dans la fenêtre d’examen', async () => {
    const s = fakeSession();
    const exam = { id: 9, isDestroyed: () => false, getURL: () => 'https://app.lascoapp.com/exam' };
    installPortalMediaPermissions(s, {
      isPortalUrl: isPortal,
      systemPreferences: null,
      refuseDisplayCapture: (wc) => wc.id === 9,
    });
    const portal = { id: 1, isDestroyed: () => false, getURL: () => 'https://app.lascoapp.com/w/call' };
    const evil = { id: 2, isDestroyed: () => false, getURL: () => 'https://evil.example/' };
    assert.equal(await ask(s.handlers.request, portal, 'display-capture', {}), true);
    assert.equal(await ask(s.handlers.request, evil, 'display-capture', {}), false);
    assert.equal(await ask(s.handlers.request, exam, 'display-capture', {}), false);
    assert.equal(s.handlers.check(portal, 'display-capture', 'https://app.lascoapp.com', {}), true);
    assert.equal(s.handlers.check(evil, 'display-capture', 'https://evil.example', {}), false);
    assert.equal(s.handlers.check(exam, 'display-capture', 'https://app.lascoapp.com', {}), false);
  });
});
