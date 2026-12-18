'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createIpcGate, isIpcAllowed } = require('../src/security/ipc-gate');

const PORTAL = 'https://app.lascoapp.com';
const isTrustedFrameUrl = (url) => new URL(url).origin === PORTAL;

function fakeIpcMain() {
  const emitter = new EventEmitter();
  const handlers = new Map();
  emitter.handle = (channel, fn) => handlers.set(channel, fn);
  emitter.handleOnce = emitter.handle;
  emitter.invoke = (channel, event, ...args) => Promise.resolve().then(() => handlers.get(channel)(event, ...args));
  return emitter;
}

function setup(extra = {}) {
  const logs = [];
  const gate = createIpcGate({ isTrustedFrameUrl, webChannels: ['lasco-pw:field'], log: (m) => logs.push(m), ...extra });
  const ipcMain = fakeIpcMain();
  gate.install(ipcMain);
  const portalSession = {};
  const webSession = {};
  gate.trustSession(portalSession);
  const event = (ses, url) => ({ sender: { session: ses }, senderFrame: { url, isDestroyed: () => false } });
  return { gate, ipcMain, portalSession, webSession, event, logs };
}

describe('isIpcAllowed', () => {
  const base = { channel: 'x', hasSender: true, sessionTrusted: true, isTrustedFrameUrl, webChannels: new Set() };
  it('portal page in the portal session: allowed', () => {
    assert.equal(isIpcAllowed({ ...base, frameUrl: `${PORTAL}/ws/contacts` }), true);
  });
  it('Lasco file page in a trusted session: allowed', () => {
    assert.equal(isIpcAllowed({ ...base, frameUrl: 'file:///Applications/Lasco.app/settings.html' }), true);
  });
  it('OAuth provider page shown in the portal window: refused', () => {
    assert.equal(isIpcAllowed({ ...base, frameUrl: 'https://accounts.google.com/o/oauth2' }), false);
  });
  it('web session, even with a portal-looking URL: refused', () => {
    assert.equal(isIpcAllowed({ ...base, sessionTrusted: false, frameUrl: `${PORTAL}/` }), false);
  });
  it('destroyed frame (no URL): refused', () => {
    assert.equal(isIpcAllowed({ ...base, frameUrl: null }), false);
  });
  it('restricted page: only its own channels, even from the portal origin', () => {
    const restrictedChannels = new Set(['exam-mode-attest']);
    assert.equal(isIpcAllowed({ ...base, frameUrl: `${PORTAL}/x`, channel: 'exam-mode-attest', restrictedChannels }), true);
    assert.equal(isIpcAllowed({ ...base, frameUrl: `${PORTAL}/x`, channel: 'host-ops-execute', restrictedChannels }), false);
    assert.equal(isIpcAllowed({ ...base, frameUrl: `${PORTAL}/x`, channel: 'w', webChannels: new Set(['w']), restrictedChannels }), false);
    assert.equal(isIpcAllowed({ ...base, sessionTrusted: false, frameUrl: `${PORTAL}/x`, channel: 'exam-mode-attest', restrictedChannels }), false);
  });
  it('extension page: router channels in its own name only', () => {
    const ext = 'hehggadaopoacecdllhhajmbjkdcmajg';
    const other = 'aeblfdkhhhdcdjpifhhbdiojplfjncoa';
    const page = `chrome-extension://${ext}/codex-work-sidepanel.html`;
    const web = { ...base, sessionTrusted: false, extensionChannels: new Set(['crx-msg', 'crx-add-listener']) };
    assert.equal(isIpcAllowed({ ...web, channel: 'crx-msg', frameUrl: page, args: [ext, 'tabs.query'] }), true);
    assert.equal(isIpcAllowed({ ...web, channel: 'crx-add-listener', frameUrl: page, args: [ext, 'tabs.onUpdated'] }), true);
    // Au nom d'une autre extension, depuis un site, sans identifiant, autre canal : refusé.
    assert.equal(isIpcAllowed({ ...web, channel: 'crx-msg', frameUrl: page, args: [other, 'tabs.query'] }), false);
    assert.equal(isIpcAllowed({ ...web, channel: 'crx-msg', frameUrl: 'https://evil.test/', args: [ext, 'tabs.query'] }), false);
    assert.equal(isIpcAllowed({ ...web, channel: 'crx-msg', frameUrl: page, args: [] }), false);
    assert.equal(isIpcAllowed({ ...web, channel: 'history-list', frameUrl: page, args: [ext] }), false);
    // Page restreinte : jamais.
    assert.equal(isIpcAllowed({ ...web, channel: 'crx-msg', frameUrl: page, args: [ext], restrictedChannels: new Set(['x']) }), false);
  });
  it('web channel: allowed from anywhere', () => {
    assert.equal(isIpcAllowed({ ...base, sessionTrusted: false, frameUrl: 'https://evil.test/', channel: 'w', webChannels: new Set(['w']) }), true);
  });
});

describe('createIpcGate', () => {
  it('drops messages from a web tab, delivers the portal ones', () => {
    const { ipcMain, portalSession, webSession, event, logs } = setup();
    const seen = [];
    ipcMain.on('update-install-now', (_e, v) => seen.push(v));
    ipcMain.emit('update-install-now', event(webSession, 'https://evil.test/'), 'web');
    ipcMain.emit('update-install-now', event(portalSession, `${PORTAL}/`), 'portal');
    assert.deepEqual(seen, ['portal']);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /update-install-now/);
  });

  it('rejects handle() calls from a web tab', async () => {
    const { ipcMain, portalSession, webSession, event } = setup();
    ipcMain.handle('history-list', () => 'ok');
    await assert.rejects(ipcMain.invoke('history-list', event(webSession, 'https://evil.test/')), /forbidden/);
    assert.equal(await ipcMain.invoke('history-list', event(portalSession, `${PORTAL}/`)), 'ok');
  });

  it('lets web pages reach their preload channels', () => {
    const { ipcMain, webSession, event, gate } = setup();
    const seen = [];
    ipcMain.on('lasco-pw:field', () => seen.push('pw'));
    gate.allowWebChannels(['crx-msg']);
    ipcMain.on('crx-msg', () => seen.push('crx'));
    ipcMain.emit('lasco-pw:field', event(webSession, 'https://site.test/login'));
    ipcMain.emit('crx-msg', event(webSession, 'https://site.test/'));
    assert.deepEqual(seen, ['pw', 'crx']);
  });

  it('extension pages reach the extension router by default (side panel, popups)', async () => {
    const { ipcMain, webSession, event } = setup();
    const ext = 'hehggadaopoacecdllhhajmbjkdcmajg';
    ipcMain.handle('crx-msg', (_e, _id, name) => `ok:${name}`);
    const panel = event(webSession, `chrome-extension://${ext}/codex-work-sidepanel.html`);
    assert.equal(await ipcMain.invoke('crx-msg', panel, ext, 'tabs.query'), 'ok:tabs.query');
    await assert.rejects(ipcMain.invoke('crx-msg', panel, 'aeblfdkhhhdcdjpifhhbdiojplfjncoa', 'tabs.query'), /forbidden/);
    await assert.rejects(ipcMain.invoke('crx-msg', event(webSession, 'https://evil.test/'), ext, 'tabs.query'), /forbidden/);
    const seen = [];
    ipcMain.on('crx-add-listener', (_e, id, name) => seen.push(`${id}:${name}`));
    ipcMain.emit('crx-add-listener', panel, ext, 'tabs.onUpdated');
    ipcMain.emit('crx-add-listener', event(webSession, 'https://evil.test/'), ext, 'tabs.onUpdated');
    assert.deepEqual(seen, [`${ext}:tabs.onUpdated`]);
  });

  it('restrictWebContents limits one page, unrestrict gives it back', async () => {
    const { ipcMain, portalSession, gate } = setup();
    ipcMain.handle('host-ops-execute', () => 'ok');
    ipcMain.handle('exam-mode-attest', () => 'proof');
    const ev = (id) => ({ sender: { id, session: portalSession }, senderFrame: { url: `${PORTAL}/e/x/dashboard/mes-epreuves/1`, isDestroyed: () => false } });
    gate.restrictWebContents(7, ['exam-mode-attest']);
    await assert.rejects(ipcMain.invoke('host-ops-execute', ev(7)), /forbidden/);
    assert.equal(await ipcMain.invoke('exam-mode-attest', ev(7)), 'proof');
    assert.equal(await ipcMain.invoke('host-ops-execute', ev(8)), 'ok');
    gate.unrestrictWebContents(7);
    assert.equal(await ipcMain.invoke('host-ops-execute', ev(7)), 'ok');
  });

  it('removeListener still removes the original listener', () => {
    const { ipcMain, portalSession, event } = setup();
    const seen = [];
    const listener = () => seen.push(1);
    ipcMain.on('c', listener);
    ipcMain.removeListener('c', listener);
    ipcMain.emit('c', event(portalSession, `${PORTAL}/`));
    assert.deepEqual(seen, []);
  });
});
