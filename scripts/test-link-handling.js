'use strict';

const { describe, it, mock } = require('node:test');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const { normalizeSettings, createSettingsStore, extractPortalTarget } = require('../src/link-handling');
const { createOnboardingCheckoutOpener } = require('../src/onboarding-checkout');
const { DEFAULT_SHORTCUTS } = require('../src/background-mode');
const BASE = { keepInBackground: true, backgroundHintShown: false, downloadsDirectory: null, downloadsAskWhere: false, tabSleepMinutes: 30, tabSleepNeverSites: [], tabSleepMaxLive: 10, tabSleepPinned: false, safeBrowsingEnabled: true, httpsFirstEnabled: true, pictureInPictureAuto: true, shortcuts: { ...DEFAULT_SHORTCUTS } };

const isPortal = (u) => new URL(u).hostname === 'app.lascoapp.com';

describe('link handling', () => {
  it('extracts targets from lasco:// links', () => {
    assert.equal(extractPortalTarget('lasco://open?target=%2Fa%2Fb%3Fx%3D1', isPortal), '/a/b?x=1');
    assert.equal(extractPortalTarget('lasco://open?target=evil', isPortal), null);
    assert.equal(extractPortalTarget('lasco://open?target=%2F%2Fevil.com', isPortal), null);
    assert.equal(extractPortalTarget('lasco://open', isPortal), null);
  });

  it('extracts paths from portal https links only', () => {
    assert.equal(extractPortalTarget('https://app.lascoapp.com/s/w?x=1#h', isPortal), '/s/w?x=1#h');
    assert.equal(extractPortalTarget('https://example.com/s', isPortal), null);
    assert.equal(extractPortalTarget('javascript:alert(1)', isPortal), null);
    assert.equal(extractPortalTarget('not a url', isPortal), null);
  });

  it('normalizes settings with defaults', () => {
    assert.deepEqual(normalizeSettings(null), { openLinksInApp: true, themeSource: 'system', ...BASE });
    assert.deepEqual(normalizeSettings({ openLinksInApp: 'no', x: 1 }), { openLinksInApp: true, themeSource: 'system', ...BASE });
    assert.deepEqual(normalizeSettings({ openLinksInApp: false }), { openLinksInApp: false, themeSource: 'system', ...BASE });
    assert.deepEqual(normalizeSettings({ themeSource: 'dark' }), { openLinksInApp: true, themeSource: 'dark', ...BASE });
    assert.deepEqual(normalizeSettings({ themeSource: 'sepia' }), { openLinksInApp: true, themeSource: 'system', ...BASE });
    // Téléchargements : chemin absolu seulement, booléen pour « Enregistrer sous ».
    assert.equal(normalizeSettings({ downloadsDirectory: '/Users/me/Dl' }).downloadsDirectory, '/Users/me/Dl');
    assert.equal(normalizeSettings({ downloadsDirectory: 'relative/dir' }).downloadsDirectory, null);
    assert.equal(normalizeSettings({ downloadsAskWhere: true }).downloadsAskWhere, true);
    assert.equal(normalizeSettings({ downloadsAskWhere: 'yes' }).downloadsAskWhere, false);
    // Protection contre les sites dangereux : activée par défaut.
    assert.equal(normalizeSettings({ safeBrowsingEnabled: false }).safeBrowsingEnabled, false);
    assert.equal(normalizeSettings({ safeBrowsingEnabled: 'no' }).safeBrowsingEnabled, true);
    assert.equal(normalizeSettings({ httpsFirstEnabled: false }).httpsFirstEnabled, false);
  });

  it('persists settings through the store', () => {
    const files = new Map();
    const fsImpl = {
      readFileSync: (p) => {
        if (!files.has(p)) throw new Error('ENOENT');
        return files.get(p);
      },
      writeFileSync: (p, c) => files.set(p, c),
      mkdirSync: () => {},
    };
    const store = createSettingsStore('/tmp/s.json', fsImpl);
    assert.equal(store.get().openLinksInApp, true);
    assert.equal(store.set({ openLinksInApp: false }).openLinksInApp, false);
    assert.equal(createSettingsStore('/tmp/s.json', fsImpl).get().openLinksInApp, false);
  });
});


describe('hosted checkout from onboarding', () => {
  it('recognises the live Checkout prefixes Stripe returns', () => {
    const opened = [];
    class BrowserWindow {
      constructor() {
        this.webContents = new EventEmitter();
        this.webContents.setWindowOpenHandler = () => {};
        this.webContents.session = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} };
        opened.push(this);
      }
      loadURL = async () => {};
      focus() {}
      close() {}
      isDestroyed = () => false;
    }
    const portalWindow = { webContents: { getURL: () => 'app://app.lascoapp.com/new' } };
    for (const checkoutUrl of [
      'https://checkout.stripe.com/c/pay/cs_test_fixture#fid',
      'https://checkout.stripe.com/g/pay/cs_live_fixture#fid',
    ]) {
      const open = createOnboardingCheckoutOpener({ BrowserWindow, portalWindow, portalUrl: 'app://app.lascoapp.com/', returnToPortal() {} });
      assert.equal(open(checkoutUrl), true, checkoutUrl);
    }
    assert.equal(opened.length, 2);
  });

  it('opens outside the portal, then returns the checkout result to the original window', () => {
    const portalUrl = 'app://app.lascoapp.com';
    const checkoutUrl = 'https://checkout.stripe.com/c/pay/cs_test_fixture';
    const portalWindow = { webContents: { getURL: mock.fn(() => portalUrl + '/new') } };
    const returnToPortal = mock.fn();
    const windows = [];
    class BrowserWindow {
      constructor(options) {
        this.options = options;
        this.webContents = new EventEmitter();
        this.webContents.setWindowOpenHandler = mock.fn();
        this.webContents.session = {
          setPermissionRequestHandler: mock.fn(),
          setPermissionCheckHandler: mock.fn(),
        };
        windows.push(this);
      }
      loadURL = mock.fn(async () => {});
      focus = mock.fn();
      close = mock.fn();
      isDestroyed = () => this.close.mock.callCount() > 0;
    }
    const open = createOnboardingCheckoutOpener({ BrowserWindow, portalWindow, portalUrl, returnToPortal });

    assert.equal(open('https://checkout.stripe.com.example/c/pay/test'), false);
    assert.equal(open('https://checkout.stripe.com/c/other/cs_test_fixture'), false);
    assert.equal(open(checkoutUrl), true);
    assert.equal(open(checkoutUrl), true);
    assert.equal(windows.length, 1);
    const [payment] = windows;
    assert.equal(payment.options.parent, portalWindow);
    assert.equal(payment.options.webPreferences.preload, undefined);
    assert.equal(payment.loadURL.mock.calls[0].arguments[0], checkoutUrl);
    assert.equal(payment.focus.mock.callCount(), 1);

    const target = '/new?checkout=success&onboarding=1&workspaceSlug=acme&session_id=cs_test_fixture';
    const url = 'lasco://open?target=' + encodeURIComponent(target);
    const preventDefault = mock.fn();
    payment.webContents.emit('will-redirect', { url, isMainFrame: false, preventDefault });
    assert.equal(returnToPortal.mock.callCount(), 0);
    payment.webContents.emit('will-redirect', { url, isMainFrame: true, preventDefault });
    assert.equal(preventDefault.mock.callCount(), 1);
    assert.deepEqual(returnToPortal.mock.calls[0].arguments, [target]);
    assert.equal(payment.close.mock.callCount(), 1);
  });
});
