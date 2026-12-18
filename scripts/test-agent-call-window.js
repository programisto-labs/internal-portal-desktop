'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  AGENT_CALL_FRAME_NAME,
  isCallWindowRequest,
  callWindowBounds,
  callWindowOptions,
  wireCallWindow,
  closeWhenEmpty,
  nextEmptyStrikes,
} = require('../src/agent-call/call-window');
const { createPortalCallMonitor, nextShareState, SHARE_GRACE_MS } = require('../src/agent-call/portal-call-monitor');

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
    const created = [];
    const open = wireCallWindow(win, screen, { emptyCheck: null, onCallWindow: (child) => created.push(child) });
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
    assert.deepEqual(created, [child]);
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

function fakeTimers() {
  const pending = [];
  return {
    setTimeout: (fn) => { pending.push({ fn, every: false }); return pending.length; },
    clearTimeout: () => {},
    setInterval: (fn) => { pending.push({ fn, every: true }); return pending.length; },
    clearInterval: () => {},
    /** Lance chaque minuteur une fois (le délai de grâce, puis un relevé). */
    async run(times = 1) {
      for (let i = 0; i < times; i += 1) {
        for (const t of [...pending]) {
          if (!t.every) pending.splice(pending.indexOf(t), 1);
          await t.fn();
        }
        await new Promise((r) => setImmediate(r));
      }
    },
  };
}

function fakeChild(contentAnswers) {
  const child = new EventEmitter();
  child.webContents = new EventEmitter();
  child.webContents.isDestroyed = () => false;
  child.webContents.executeJavaScriptInIsolatedWorld = async () => contentAnswers.shift();
  let destroyed = false;
  child.isDestroyed = () => destroyed;
  child.destroy = () => {
    destroyed = true;
  };
  return child;
}

describe('fenêtre d’appel restée vide (noire)', () => {
  it('trois relevés vides de suite : fermée ; un relevé avec l’appel remet le compte à zéro', async () => {
    assert.equal(nextEmptyStrikes(2, true), 0);
    assert.equal(nextEmptyStrikes(2, false), 3);

    const empty = fakeChild([false, false, false]);
    const timers = fakeTimers();
    closeWhenEmpty(empty, { timers, check: { graceMs: 0, intervalMs: 0, strikes: 3 } });
    await timers.run(1);
    assert.equal(empty.isDestroyed(), false);
    await timers.run(2);
    assert.equal(empty.isDestroyed(), true);

    const drawn = fakeChild([false, true, false, false, true]);
    const t2 = fakeTimers();
    closeWhenEmpty(drawn, { timers: t2, check: { graceMs: 0, intervalMs: 0, strikes: 3 } });
    await t2.run(4);
    assert.equal(drawn.isDestroyed(), false);
  });

  it('relevé impossible (page en chargement) : ni plein ni vide ; rendu disparu : fermée', async () => {
    const loading = fakeChild([]);
    loading.webContents.executeJavaScriptInIsolatedWorld = async () => {
      throw new Error('not ready');
    };
    const timers = fakeTimers();
    closeWhenEmpty(loading, { timers, check: { graceMs: 0, intervalMs: 0, strikes: 1 } });
    await timers.run(3);
    assert.equal(loading.isDestroyed(), false);
    loading.webContents.emit('render-process-gone');
    assert.equal(loading.isDestroyed(), true);
  });
});

describe('appel du portail en cours : rythme et partage d’écran', () => {
  it('partage vu puis disparu deux relevés de suite : fini', () => {
    let state = nextShareState(null, { started: true, now: 0 });
    assert.equal(state.active, true);
    state = nextShareState(state, { probeSharing: true, now: 3000 });
    state = nextShareState(state, { probeSharing: false, now: 6000 });
    assert.equal(state.active, true);
    state = nextShareState(state, { probeSharing: false, now: 9000 });
    assert.equal(state.active, false);
  });

  it('partage jamais vu dans la page : gardé pendant l’appel, fini après lui (et le délai de grâce)', () => {
    let state = nextShareState(null, { started: true, now: 0 });
    state = nextShareState(state, { now: SHARE_GRACE_MS + 1, live: true });
    assert.equal(state.active, true);
    state = nextShareState(state, { now: SHARE_GRACE_MS + 1, callWindowOpen: true });
    assert.equal(state.active, true);
    state = nextShareState(state, { now: 1000 });
    assert.equal(state.active, true);
    state = nextShareState(state, { now: SHARE_GRACE_MS + 1 });
    assert.equal(state.active, false);
  });

  function fakeContents(id, answers) {
    const wc = new EventEmitter();
    wc.id = id;
    wc.isDestroyed = () => false;
    wc.executeJavaScriptInIsolatedWorld = async () => answers.shift() || { live: false, sharing: false };
    return wc;
  }

  it('micro accordé puis appel fini ; partage : fenêtre d’appel protégée puis rendue à la capture', async () => {
    const changes = [];
    let now = 0;
    let intervals = 0;
    const monitor = createPortalCallMonitor({
      onChange: (state) => changes.push(state),
      now: () => now,
      setInterval: () => {
        intervals += 1;
        return { unref() {} };
      },
      clearInterval: () => {},
    });
    const main = fakeContents(1, [{ live: true, sharing: false }, { live: true, sharing: true }, { live: true, sharing: false }, { live: true, sharing: false }, { live: false, sharing: false }]);
    monitor.mediaGranted(main);
    assert.equal(intervals, 1);
    await monitor.tick();
    assert.deepEqual(changes.pop(), { inCall: true, sharing: false });

    monitor.captureStarted(main);
    assert.deepEqual(changes.pop(), { inCall: true, sharing: true });
    const child = new EventEmitter();
    child.isDestroyed = () => false;
    child.webContents = fakeContents(2, []);
    monitor.callWindowOpened(child);
    assert.deepEqual(monitor.callWindows(), [child]);

    now = 3000;
    await monitor.tick(); // partage vu
    await monitor.tick(); // disparu une fois
    assert.equal(monitor.state().sharing, true);
    await monitor.tick(); // disparu deux fois : fini
    assert.deepEqual(changes.pop(), { inCall: true, sharing: false });

    child.emit('closed');
    await monitor.tick(); // plus de flux vivant, plus de fenêtre d'appel
    assert.deepEqual(changes.pop(), { inCall: false, sharing: false });
  });
});
