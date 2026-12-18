'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  canShareDisplay,
  isShareableOrigin,
  pickedStreams,
  displayCaptureAllowed,
  shareableSources,
  needsScreenRecordingPermission,
  sameSource,
} = require('../src/browser-tabs/screen-share-rules');
const { installScreenShare } = require('../src/browser-tabs/screen-share');
const { createSitePermissionStore, createSitePermissionHandlers } = require('../src/browser-tabs/site-permissions');
const { pickerTexts } = require('../src/browser-tabs/screen-share-texts');

const frame = {};
const req = (over = {}) => ({ frame, securityOrigin: 'https://meet.google.com', videoRequested: true, audioRequested: false, userGesture: true, ...over });

describe('partage d’écran : règles (docs/screen-sharing.md)', () => {
  it('ne sert qu’une demande vidéo, avec geste, cadre vivant et page sûre', () => {
    assert.equal(canShareDisplay(req()), true);
    assert.equal(canShareDisplay(req({ userGesture: false })), false);
    assert.equal(canShareDisplay(req({ frame: null })), false);
    assert.equal(canShareDisplay(req({ videoRequested: false })), false);
    assert.equal(canShareDisplay(req({ securityOrigin: 'http://evil.example' })), false);
    assert.equal(isShareableOrigin('http://localhost:3000'), true);
    assert.equal(isShareableOrigin('file:///x'), false);
  });

  it('ne rend que la source choisie, son du système seulement sur Windows', () => {
    const source = { id: 'screen:1:0' };
    assert.deepEqual(pickedStreams({ request: req(), choice: { id: 'screen:1:0' }, source, platform: 'darwin' }), { video: source });
    assert.equal(pickedStreams({ request: req(), choice: { id: 'screen:2:0' }, source, platform: 'darwin' }), null);
    assert.deepEqual(
      pickedStreams({ request: req({ audioRequested: true }), choice: { id: 'screen:1:0', audio: true }, source, platform: 'win32' }),
      { video: source, audio: 'loopback' },
    );
    assert.deepEqual(
      pickedStreams({ request: req({ audioRequested: true }), choice: { id: 'screen:1:0', audio: true }, source, platform: 'linux' }),
      { video: source },
    );
  });

  it('une fenêtre choisie est partagée, même relue sous un autre indice ; jamais une autre', () => {
    const choice = { id: 'window:4242:0', kind: 'window' };
    assert.deepEqual(pickedStreams({ request: req(), choice, source: { id: 'window:4242:0' }, platform: 'darwin' }), { video: { id: 'window:4242:0' } });
    assert.deepEqual(pickedStreams({ request: req(), choice, source: { id: 'window:4242:1' }, platform: 'darwin' }), { video: { id: 'window:4242:1' } });
    assert.equal(pickedStreams({ request: req(), choice, source: { id: 'window:4243:0' }, platform: 'darwin' }), null);
    assert.equal(sameSource('screen:1:0', 'screen:1:1'), false);
    assert.equal(sameSource('window:12:0', 'window:12:3'), true);
  });

  it('jamais une fenêtre de Lasco dans la liste (effet miroir), les écrans et les autres apps oui', () => {
    const sources = [
      { id: 'screen:1:0', name: 'Écran 1' },
      { id: 'window:100:0', name: 'Lasco' },
      { id: 'window:101:0', name: 'Réunion de Florian' },
      { id: 'window:200:0', name: 'Notes' },
      { id: 'tab:3', name: 'bizarre' },
    ];
    const kept = shareableSources(sources, { ownSourceIds: ['window:100:0', 'window:101:1'] });
    assert.deepEqual(kept.map((s) => s.id), ['screen:1:0', 'window:200:0']);
    assert.deepEqual(shareableSources(null), []);
  });

  it('bandeau « Enregistrement de l’écran » : macOS sans l’autorisation seulement', () => {
    assert.equal(needsScreenRecordingPermission('darwin', 'denied'), true);
    assert.equal(needsScreenRecordingPermission('darwin', 'not-determined'), true);
    assert.equal(needsScreenRecordingPermission('darwin', 'granted'), false);
    assert.equal(needsScreenRecordingPermission('win32', 'denied'), false);
  });

  it('permission display-capture : jamais retenue, refusée si le site ou le défaut bloque', () => {
    assert.equal(displayCaptureAllowed({ origin: 'https://meet.google.com', stored: null, defaultDecision: null }), true);
    assert.equal(displayCaptureAllowed({ origin: 'https://meet.google.com', stored: 'block' }), false);
    assert.equal(displayCaptureAllowed({ origin: 'https://meet.google.com', stored: null, defaultDecision: 'block' }), false);
    assert.equal(displayCaptureAllowed({ origin: '' }), false);
  });

  it('textes du sélecteur selon la langue', () => {
    assert.equal(pickerTexts('en-US').share, 'Share');
    assert.equal(pickerTexts('de').share, 'Partager');
  });
});

describe('partage d’écran : gestionnaire de session', () => {
  function fakeSession() {
    const s = {};
    s.setDisplayMediaRequestHandler = (handler, opts) => {
      s.handler = handler;
      s.opts = opts;
    };
    return s;
  }
  const call = (s, request) => new Promise((resolve) => s.handler(request, resolve));

  it('le sélecteur de Lasco partout, jamais celui du système (macOS compris)', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const s = fakeSession();
      installScreenShare(s, { platform, pickSource: async () => null, findSource: async () => null });
      assert.deepEqual(s.opts, { useSystemPicker: false }, platform);
    }
  });

  it('macOS : une fenêtre d’une autre app choisie est partagée de bout en bout', async () => {
    const s = fakeSession();
    installScreenShare(s, {
      platform: 'darwin',
      pickSource: async () => ({ id: 'window:777:0', kind: 'window' }),
      findSource: async () => ({ id: 'window:777:0', name: 'Notes' }),
    });
    assert.deepEqual(await call(s, req()), { video: { id: 'window:777:0', name: 'Notes' } });
  });

  it('partage la source choisie ; annuler ou une demande sans geste ne partage rien', async () => {
    const s = fakeSession();
    let picked = 0;
    installScreenShare(s, {
      platform: 'linux',
      pickSource: async () => {
        picked += 1;
        return { id: 'window:42:0', kind: 'window' };
      },
      findSource: async (id) => ({ id }),
    });
    assert.deepEqual(await call(s, req()), { video: { id: 'window:42:0' } });
    assert.equal(await call(s, req({ userGesture: false })), null);
    assert.equal(picked, 1);

    const cancelled = fakeSession();
    installScreenShare(cancelled, { platform: 'linux', pickSource: async () => null, findSource: async () => null });
    assert.equal(await call(cancelled, req()), null);

    const failing = fakeSession();
    installScreenShare(failing, { platform: 'linux', pickSource: async () => { throw new Error('boom'); }, findSource: async () => null, log: { warn() {} } });
    assert.equal(await call(failing, req()), null);
  });
});

describe('partage d’écran : session du portail (appels entre membres)', () => {
  function fakeSession() {
    const s = {};
    s.setDisplayMediaRequestHandler = (handler, opts) => {
      s.handler = handler;
      s.opts = opts;
    };
    return s;
  }
  const call = (s, request) => new Promise((resolve) => s.handler(request, resolve));
  const isPortalOrigin = (origin) => {
    try {
      return new URL(origin).hostname === 'app.lascoapp.com';
    } catch (_) {
      return false;
    }
  };

  it('page du portail seulement, toujours avec un geste ; la règle en plus ne fait jamais planter', async () => {
    const s = fakeSession();
    let picked = 0;
    installScreenShare(s, {
      platform: 'win32',
      allowRequest: (request) => isPortalOrigin(request.securityOrigin),
      pickSource: async () => {
        picked += 1;
        return { id: 'screen:1:0', kind: 'screen' };
      },
      findSource: async (id) => ({ id }),
    });
    const portal = { securityOrigin: 'https://app.lascoapp.com' };
    assert.deepEqual(await call(s, req(portal)), { video: { id: 'screen:1:0' } });
    assert.equal(await call(s, req({ ...portal, userGesture: false })), null);
    assert.equal(await call(s, req({ securityOrigin: 'https://meet.google.com' })), null);
    assert.equal(picked, 1);

    const throwing = fakeSession();
    installScreenShare(throwing, {
      platform: 'win32',
      allowRequest: () => { throw new Error('boom'); },
      pickSource: async () => ({ id: 'screen:1:0', kind: 'screen' }),
      findSource: async (id) => ({ id }),
    });
    assert.equal(await call(throwing, req(portal)), null);
  });
});

describe('autorisations des sites : display-capture', () => {
  const tab = (url) => ({ id: 7, isDestroyed: () => false, getURL: () => url });
  const request = (handlers, wc, permission) => new Promise((resolve) => handlers.request(wc, permission, resolve, {}));

  it('accordée sans question ni mémoire : le sélecteur de source est le consentement', async () => {
    const store = createSitePermissionStore({});
    let asked = 0;
    const granted = [];
    const handlers = createSitePermissionHandlers({
      store,
      ask: async () => { asked += 1; return 'allow'; },
      ensureSystemMediaAccess: async () => true,
      onMediaGranted: (wc) => granted.push(wc.id),
    });
    assert.equal(await request(handlers, tab('https://meet.google.com/abc'), 'display-capture'), true);
    assert.equal(asked, 0);
    assert.equal(store.get('https://meet.google.com', 'display-capture'), null);
    // Onglet en appel : jamais mis en veille pendant le partage.
    assert.deepEqual(granted, [7]);
  });

  it('refusée sans site (page vide ou détruite)', async () => {
    const store = createSitePermissionStore({});
    const handlers = createSitePermissionHandlers({ store, ask: async () => 'allow', ensureSystemMediaAccess: async () => true });
    assert.equal(await request(handlers, tab('about:blank'), 'display-capture'), false);
  });
});
