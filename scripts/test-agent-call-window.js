'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { AGENT_CALL_FRAME_NAME, isCallWindowRequest, callWindowBounds, callWindowOptions, wireCallWindow } = require('../src/agent-call/call-window');

const screen = {
  getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 875 } }),
  getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }),
};

describe('fenêtre d’appel du portail', () => {
  it('seulement le cadre de l’appel, sur une page vide', () => {
    assert.equal(isCallWindowRequest({ url: 'about:blank', frameName: AGENT_CALL_FRAME_NAME }), true);
    assert.equal(isCallWindowRequest({ url: '', frameName: AGENT_CALL_FRAME_NAME }), true);
    assert.equal(isCallWindowRequest({ url: 'https://evil.test', frameName: AGENT_CALL_FRAME_NAME }), false);
    assert.equal(isCallWindowRequest({ url: 'about:blank', frameName: '' }), false);
  });

  it('en bas à droite de l’écran de la fenêtre principale', () => {
    assert.deepEqual(callWindowBounds(screen, { x: 10, y: 10, width: 800, height: 600 }), { width: 360, height: 560, x: 1056, y: 316 });
  });

  it('autorise sans cadre et au premier plan, refuse le reste, ferme avec la fenêtre principale', () => {
    const calls = [];
    const win = new EventEmitter();
    win.webContents = new EventEmitter();
    win.webContents.isDestroyed = () => false;
    win.webContents.send = (channel, payload) => calls.push(['send', channel, payload.focused]);
    win.isDestroyed = () => false;
    win.getBounds = () => ({ x: 0, y: 0, width: 800, height: 600 });
    const open = wireCallWindow(win, screen);
    win.emit('blur');
    win.emit('focus');
    assert.deepEqual(calls.splice(0), [['send', 'call-window-host-focus', false], ['send', 'call-window-host-focus', true]]);
    const allowed = open({ url: 'about:blank', frameName: AGENT_CALL_FRAME_NAME });
    assert.equal(allowed.action, 'allow');
    assert.equal(allowed.overrideBrowserWindowOptions.frame, false);
    assert.equal(allowed.overrideBrowserWindowOptions.alwaysOnTop, true);
    assert.equal(allowed.overrideBrowserWindowOptions.show, false);
    assert.equal(open({ url: 'https://site.test', frameName: '' }), null);

    const child = new EventEmitter();
    child.webContents = new EventEmitter();
    child.webContents.setWindowOpenHandler = (handler) => calls.push(['open', handler().action]);
    child.setAlwaysOnTop = (flag, level) => calls.push(['top', flag, level]);
    child.setVisibleOnAllWorkspaces = (flag, options) => calls.push(['all', flag, options.skipTransformProcessType]);
    child.isVisible = () => false;
    child.showInactive = () => calls.push(['showInactive']);
    let destroyed = false;
    child.isDestroyed = () => destroyed;
    child.destroy = () => { destroyed = true; };
    win.webContents.emit('did-create-window', child, { frameName: AGENT_CALL_FRAME_NAME });
    assert.deepEqual(calls, [['top', true, 'floating'], ['all', true, true], ['open', 'deny'], ['showInactive']]);
    win.emit('closed');
    assert.equal(destroyed, true);
  });

  it('panneau sur macOS : flotte sur tous les bureaux sans activer Lasco', () => {
    assert.equal(callWindowOptions(screen, null, 'darwin').type, 'panel');
    assert.equal(callWindowOptions(screen, null, 'win32').type, undefined);
  });

  it('double clic sur le bandeau et bouton vert : agrandie (zoom natif), jamais en plein écran', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const options = callWindowOptions(screen, null, platform);
      assert.equal(options.maximizable, true);
      assert.equal(options.resizable, true);
      assert.equal(options.fullscreenable, false);
      assert.equal(options.minimizable, false);
      // Boutons de fenêtre à leur place par défaut : le portail leur laisse 76 px à gauche du bandeau.
      assert.equal(options.trafficLightPosition, undefined);
    }
  });
});
