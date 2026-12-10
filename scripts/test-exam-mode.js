'use strict';

/**
 * Mode examen sécurisé (docs/exam-mode.md) : adresse d'une épreuve, navigation permise, défi et preuve,
 * fenêtre d'examen avec un faux Electron (kiosque, session du portail, autres fenêtres masquées, menu,
 * presse-papiers, sorties signalées, fermeture confirmée), barrière IPC et preload.
 */
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const rules = require('../src/exam-window/rules');
const { createExamModeController, CONFIRM } = require('../src/exam-window/window');
const { createIpcGate } = require('../src/security/ipc-gate');

const PORTAL = 'https://app.lascoapp.com';
const EXAM = `${PORTAL}/ecole/paris/dashboard/mes-epreuves/abc123?lascoExam=1`;
const CHALLENGE = 'a'.repeat(64);
const KEY = 'k'.repeat(40);

describe('exam mode: exam address', () => {
  it('accepts a portal exam page with lascoExam=1', () => {
    const r = rules.validateExamUrl(EXAM, PORTAL);
    assert.equal(r.ok, true);
    assert.equal(r.examPrefix, '/ecole/paris/dashboard/mes-epreuves/');
  });
  it('accepts the bundled front origin (app://)', () => {
    const r = rules.validateExamUrl('app://app.lascoapp.com/e/x/dashboard/mes-epreuves/1?lascoExam=1', 'app://app.lascoapp.com');
    assert.equal(r.ok, true);
  });
  it('refuses another origin, another path, a missing flag or credentials', () => {
    for (const url of [
      'https://evil.test/e/x/dashboard/mes-epreuves/1?lascoExam=1',
      `${PORTAL}/e/x/contacts?lascoExam=1`,
      `${PORTAL}/e/x/dashboard/mes-epreuves/1`,
      `${PORTAL}/e/x/dashboard/mes-epreuves/1?lascoExam=0`,
      'https://u:p@app.lascoapp.com/e/x/dashboard/mes-epreuves/1?lascoExam=1',
      'not a url',
      42,
    ]) {
      assert.deepEqual(rules.validateExamUrl(url, PORTAL), { ok: false, error: 'invalid-url' }, String(url));
    }
  });
});

describe('exam mode: navigation allowlist', () => {
  const opts = {
    portalOrigin: PORTAL,
    examPrefix: '/ecole/paris/dashboard/mes-epreuves/',
    isAuthProviderUrl: (url) => new URL(url).hostname === 'login.microsoftonline.com',
  };
  it('allows the exams of the same entity (query kept) and the portal login pages', () => {
    for (const url of [
      `${PORTAL}/ecole/paris/dashboard/mes-epreuves/abc123?lascoExam=1`,
      `${PORTAL}/ecole/paris/dashboard/mes-epreuves/other/result?lascoExam=1`,
      `${PORTAL}/login`,
      `${PORTAL}/login/azure-callback?code=x`,
      `${PORTAL}/callback`,
      `${PORTAL}/auth/callback`,
      `${PORTAL}/auth/microsoft-callback`,
      `${PORTAL}/ecole/login`,
      `${PORTAL}/ecole/callback`,
      `${PORTAL}/ecole/workspace/login`,
      `${PORTAL}/ecole/paris/login`,
      `${PORTAL}/ecole/paris/login/microsoft-callback`,
      'https://login.microsoftonline.com/common/oauth2/authorize',
    ]) {
      assert.equal(rules.isAllowedExamNavigation(url, opts), true, url);
    }
  });
  it('blocks the rest of the portal, path tricks and other sites', () => {
    for (const url of [
      `${PORTAL}/ecole/paris/contacts`,
      `${PORTAL}/ecole/paris/dashboard/mes-epreuves/../../contacts`,
      `${PORTAL}/ecole/paris/dashboard/mes-epreuves/%2e%2e/%2e%2e/contacts`,
      `${PORTAL}/ecole/autre/dashboard/mes-epreuves/abc`,
      `${PORTAL}/ecole/paris/dashboard/mes-epreuves`,
      `${PORTAL}/logout`,
      `${PORTAL}/auth/github-callback`,
      `${PORTAL}/ai/agent`,
      'https://www.google.com/search?q=reponse',
      'https://chat.openai.com/',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ]) {
      assert.equal(rules.isAllowedExamNavigation(url, opts), false, url);
    }
  });
  it('never allows anything without a valid exam prefix', () => {
    assert.equal(rules.isAllowedExamNavigation(`${PORTAL}/x`, { ...opts, examPrefix: '/' }), false);
  });
});

describe('exam mode: challenge, key and proof', () => {
  it('validates the challenge format', () => {
    assert.equal(rules.isValidChallenge(CHALLENGE), true);
    assert.equal(rules.isValidChallenge('A'.repeat(64)), false);
    assert.equal(rules.isValidChallenge('a'.repeat(63)), false);
    assert.equal(rules.isValidChallenge(null), false);
  });
  it('proof = lowercase hex HMAC-SHA256(key, "lasco-exam-v1:" + challenge)', () => {
    const expected = crypto.createHmac('sha256', KEY).update(`lasco-exam-v1:${CHALLENGE}`).digest('hex');
    assert.equal(rules.examProof(KEY, CHALLENGE), expected);
    assert.match(expected, /^[0-9a-f]{64}$/);
    assert.throws(() => rules.examProof('short', CHALLENGE));
    assert.throws(() => rules.examProof(KEY, 'zz'));
  });
  it('reads the key from the env in development only, else from the generated module', () => {
    const env = { LASCO_EXAM_ATTESTATION_KEY: KEY };
    assert.equal(rules.resolveAttestationKey({ isDev: true, env, loadGenerated: () => null }), KEY);
    assert.equal(rules.resolveAttestationKey({ isDev: false, env, loadGenerated: () => null }), null);
    assert.equal(rules.resolveAttestationKey({ isDev: false, env: {}, loadGenerated: () => 'g'.repeat(32) }), 'g'.repeat(32));
    assert.equal(rules.resolveAttestationKey({ isDev: false, env: {}, loadGenerated: () => 'short' }), null);
    assert.equal(
      rules.resolveAttestationKey({ isDev: false, env: {}, loadGenerated: () => { throw new Error('missing'); } }),
      null,
    );
  });
  it('each challenge is attested once', () => {
    const ledger = rules.createChallengeLedger();
    assert.equal(ledger.claim(CHALLENGE), true);
    assert.equal(ledger.claim(CHALLENGE), false);
  });
  it('normalizes the title (120 characters, no control characters)', () => {
    assert.equal(rules.normalizeExamTitle('  Partiel\n Réseaux '), 'Partiel Réseaux');
    assert.equal(rules.normalizeExamTitle('x'.repeat(300)).length, 120);
    assert.equal(rules.normalizeExamTitle(null), rules.DEFAULT_TITLE);
  });
});

describe('exam mode: shortcuts and menu', () => {
  it('blocks the DevTools shortcuts', () => {
    const k = (o) => ({ type: 'keyDown', ...o });
    assert.equal(rules.isDevToolsShortcut(k({ key: 'F12' }), true), true);
    assert.equal(rules.isDevToolsShortcut(k({ key: 'i', code: 'KeyI', meta: true, alt: true }), true), true);
    assert.equal(rules.isDevToolsShortcut(k({ key: 'j', code: 'KeyJ', meta: true, alt: true }), true), true);
    assert.equal(rules.isDevToolsShortcut(k({ key: 'c', code: 'KeyC', meta: true, alt: true }), true), true);
    assert.equal(rules.isDevToolsShortcut(k({ key: 'I', code: 'KeyI', control: true, shift: true }), false), true);
    assert.equal(rules.isDevToolsShortcut(k({ key: 'c', code: 'KeyC', meta: true }), true), false, '⌘C stays');
    assert.equal(rules.isDevToolsShortcut(k({ key: 'v', code: 'KeyV', control: true }), false), false, 'Ctrl+V stays');
  });
  it('the exam menu only has Quit and Edit', () => {
    const quit = [];
    const mac = rules.buildExamMenuTemplate({ isMac: true, requestClose: () => quit.push(1) });
    const labels = JSON.stringify(mac);
    assert.equal(mac.length, 2);
    for (const forbidden of ['Nouvel onglet', 'Nouvelle fenêtre', 'Réglages', 'toggleDevTools', 'reload', 'Fermer']) {
      assert.doesNotMatch(labels, new RegExp(forbidden));
    }
    const roles = mac[1].submenu.map((i) => i.role).filter(Boolean);
    assert.deepEqual(roles, ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']);
    mac[0].submenu[0].click();
    assert.equal(quit.length, 1);
    assert.equal(mac[0].submenu[0].accelerator, 'CmdOrCtrl+Q');
  });
});

describe('exam mode: window (fake Electron)', () => {
  let created;
  let allWindows;
  let calls;
  let dialogAnswer;
  let controller;
  let gate;

  class FakeWebContents extends EventEmitter {
    constructor(id) {
      super();
      this.id = id;
      this.sent = [];
      this.mainFrame = { url: '' };
      this.openHandler = null;
    }
    send(channel, payload) {
      this.sent.push([channel, payload]);
    }
    setWindowOpenHandler(fn) {
      this.openHandler = fn;
    }
    isDestroyed() {
      return false;
    }
    closeDevTools() {}
  }

  class FakeWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      this.options = options;
      this.webContents = new FakeWebContents(100 + created.length);
      this.visible = options.show !== false;
      this.destroyed = false;
      this.calls = [];
      created.push(this);
      allWindows.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    isVisible() {
      return this.visible;
    }
    isMinimized() {
      return false;
    }
    show() {
      this.visible = true;
      this.calls.push('show');
    }
    hide() {
      this.visible = false;
      this.calls.push('hide');
    }
    focus() {
      this.calls.push('focus');
    }
    restore() {}
    setAlwaysOnTop(...a) {
      this.calls.push(['alwaysOnTop', ...a]);
    }
    setVisibleOnAllWorkspaces(...a) {
      this.calls.push(['allWorkspaces', ...a]);
    }
    setContentProtection(v) {
      this.calls.push(['contentProtection', v]);
    }
    setKiosk(v) {
      this.calls.push(['kiosk', v]);
    }
    close() {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      this.emit('close', event);
      if (event.defaultPrevented) return;
      this.destroyed = true;
      allWindows.splice(allWindows.indexOf(this), 1);
      this.emit('closed');
    }
  }

  const tick = () => new Promise((resolve) => setImmediate(resolve));

  beforeEach(() => {
    created = [];
    allWindows = [];
    calls = [];
    dialogAnswer = 0;
    gate = createIpcGate({ isTrustedFrameUrl: (url) => new URL(url).origin === PORTAL, log: () => undefined });
    controller = createExamModeController({
      BrowserWindow: FakeWindow,
      windows: { getAllWindows: () => [...allWindows] },
      Menu: {
        buildFromTemplate: (t) => ({ template: t }),
        setApplicationMenu: (m) => calls.push(['menu', m.template.length]),
      },
      dialog: {
        showMessageBox: async (parent, opts) => {
          calls.push(['dialog', parent === created.find((w) => w.options.kiosk) , opts.message, opts.buttons]);
          return { response: dialogAnswer };
        },
      },
      clipboard: { clear: () => calls.push('clipboard-clear') },
      getPortalOrigin: () => PORTAL,
      getAttestationKey: () => KEY,
      isAvailable: () => true,
      preloadPath: '/app/src/exam-window/exam-preload.js',
      appVersion: '9.9.9',
      platform: 'darwin',
      loadUrl: (win, url) => calls.push(['load', url]),
      ipcGate: gate,
      suspendShortcuts: () => calls.push('shortcuts-off'),
      resumeShortcuts: () => calls.push('shortcuts-on'),
      restoreMenu: () => calls.push('menu-restored'),
      focusPortal: () => calls.push('focus-portal'),
      log: () => undefined,
    });
  });

  function openExam() {
    const main = new FakeWindow({ show: true });
    const res = controller.start({ url: EXAM, challenge: CHALLENGE, title: 'Partiel' });
    const exam = created[created.length - 1];
    exam.webContents.mainFrame.url = EXAM;
    return { main, res, exam };
  }
  const examEvent = (exam) => ({ sender: exam.webContents, senderFrame: exam.webContents.mainFrame });

  it('opens a locked-down kiosk window on the portal session with the exam preload', () => {
    const { res, exam } = openExam();
    assert.deepEqual(res, { ok: true });
    const o = exam.options;
    assert.equal(o.kiosk, true);
    assert.equal(o.fullscreen, true);
    assert.equal(o.frame, false);
    assert.equal(o.title, 'Partiel');
    assert.equal(o.webPreferences.partition, 'persist:portal');
    assert.equal(o.webPreferences.contextIsolation, true);
    assert.equal(o.webPreferences.sandbox, true);
    assert.equal(o.webPreferences.nodeIntegration, false);
    assert.equal(o.webPreferences.devTools, false);
    assert.match(o.webPreferences.preload, /exam-window[\\/]exam-preload\.js$/);
    assert.ok(o.webPreferences.additionalArguments.includes('--lasco-exam-window'));
    assert.deepEqual(exam.calls.find((c) => c[0] === 'alwaysOnTop'), ['alwaysOnTop', true, 'screen-saver']);
    assert.deepEqual(exam.calls.find((c) => c[0] === 'allWorkspaces'), ['allWorkspaces', true, { visibleOnFullScreen: true }]);
    assert.deepEqual(exam.calls.find((c) => c[0] === 'contentProtection'), ['contentProtection', true]);
    assert.deepEqual(calls.find((c) => c[0] === 'load'), ['load', new URL(EXAM).href]);
    assert.deepEqual(exam.webContents.openHandler(), { action: 'deny' });
  });

  it('hides the other Lasco windows, swaps the menu, cuts shortcuts and clears the clipboard', () => {
    const { main } = openExam();
    assert.equal(main.visible, false);
    assert.ok(calls.includes('clipboard-clear'));
    assert.ok(calls.includes('shortcuts-off'));
    assert.deepEqual(calls.find((c) => c[0] === 'menu'), ['menu', 2]);
  });

  it('refuses a second exam (busy), a bad address or challenge, and when unavailable', () => {
    openExam();
    assert.deepEqual(controller.start({ url: EXAM, challenge: CHALLENGE }), { ok: false, error: 'busy' });
  });

  it('validates the start payload', () => {
    assert.deepEqual(controller.start({ url: `${PORTAL}/x?lascoExam=1`, challenge: CHALLENGE }), { ok: false, error: 'invalid-url' });
    assert.deepEqual(controller.start({ url: EXAM, challenge: 'nope' }), { ok: false, error: 'invalid-url' });
    assert.equal(created.length, 0);
  });

  it('only lets the exam window reach its own IPC channels', () => {
    const { exam, main } = openExam();
    const portalSession = {};
    gate.trustSession(portalSession);
    const ev = (wc, url, channel) => gate.allows({ sender: { id: wc.id, session: portalSession }, senderFrame: { url, isDestroyed: () => false } }, channel);
    assert.equal(ev(exam.webContents, EXAM, 'exam-mode-attest'), true);
    assert.equal(ev(exam.webContents, EXAM, 'exam-mode-finish'), true);
    for (const channel of ['host-ops-execute', 'browser-tab-create', 'downloads-list', 'private-window-open', 'exam-mode-start', 'lasco-pw:field']) {
      assert.equal(ev(exam.webContents, EXAM, channel), false, channel);
    }
    assert.equal(ev(main.webContents, `${PORTAL}/x`, 'host-ops-execute'), true, 'portal windows unchanged');
  });

  it('attests the challenge once, with the key kept in the main process', () => {
    const { exam, main } = openExam();
    const out = controller.attest(examEvent(exam));
    assert.deepEqual(out, { challenge: CHALLENGE, proof: rules.examProof(KEY, CHALLENGE), version: '9.9.9', platform: 'darwin' });
    assert.throws(() => controller.attest(examEvent(exam)), /challenge-used/);
    const fresh = 'b'.repeat(64);
    assert.equal(controller.attest(examEvent(exam), { challenge: fresh }).proof, rules.examProof(KEY, fresh));
    assert.throws(() => controller.attest(examEvent(exam), { challenge: 'x' }), /invalid-challenge/);
    assert.throws(() => controller.attest({ sender: main.webContents, senderFrame: main.webContents.mainFrame }), /forbidden/);
    assert.throws(() => controller.attest({ sender: exam.webContents, senderFrame: { url: EXAM } }), /forbidden/, 'sub-frame');
  });

  it('blocks navigations outside the exams and the login pages', () => {
    const { exam } = openExam();
    const nav = (url) => {
      let prevented = false;
      exam.webContents.emit('will-navigate', { preventDefault: () => (prevented = true) }, url);
      return prevented;
    };
    assert.equal(nav(`${PORTAL}/ecole/paris/dashboard/mes-epreuves/abc123?lascoExam=1`), false);
    assert.equal(nav(`${PORTAL}/ecole/paris/login`), false);
    assert.equal(nav(`${PORTAL}/ecole/paris/contacts`), true);
    assert.equal(nav('https://www.google.com/'), true);
    let redirected = false;
    exam.webContents.emit('will-redirect', { preventDefault: () => (redirected = true) }, 'https://evil.test/', false, true);
    assert.equal(redirected, true);
  });

  it('blocks the DevTools shortcuts', () => {
    const { exam } = openExam();
    let prevented = false;
    exam.webContents.emit('before-input-event', { preventDefault: () => (prevented = true) }, { type: 'keyDown', key: 'i', code: 'KeyI', meta: true, alt: true });
    assert.equal(prevented, true);
  });

  it('reports blur, return and hidden to the page (no return before a leave)', async () => {
    const { exam } = openExam();
    exam.emit('focus');
    exam.emit('blur');
    exam.emit('focus');
    exam.emit('minimize');
    exam.emit('leave-full-screen');
    await tick();
    const incidents = exam.webContents.sent.filter(([c]) => c === 'exam-mode-incident').map(([, p]) => p);
    assert.deepEqual(incidents.map((i) => i.type), ['blur', 'return', 'hidden', 'hidden']);
    for (const i of incidents) assert.ok(!Number.isNaN(Date.parse(i.at)));
    assert.ok(exam.calls.some((c) => Array.isArray(c) && c[0] === 'kiosk' && c[1] === true), 'back to kiosk');
  });

  it('another Lasco window taking focus is hidden and the exam comes back', () => {
    const { exam } = openExam();
    const other = new FakeWindow({ show: true });
    assert.equal(controller.guardFocus(other), true);
    assert.equal(other.visible, false);
    assert.equal(controller.guardFocus(exam), false);
  });

  it('asks before closing; « Continuer l’épreuve » keeps the exam', async () => {
    const { exam } = openExam();
    dialogAnswer = 0;
    exam.close();
    await tick();
    await tick();
    assert.equal(exam.isDestroyed(), false);
    const d = calls.find((c) => c[0] === 'dialog');
    assert.equal(d[1], true, 'parent = exam window');
    assert.equal(d[2], CONFIRM.message);
    assert.deepEqual(d[3], ['Continuer l’épreuve', 'Quitter']);
  });

  it('« Quitter » closes it and restores everything', async () => {
    const { exam, main } = openExam();
    dialogAnswer = 1;
    const quitEvent = { prevented: false, preventDefault() { this.prevented = true; } };
    assert.equal(controller.interceptQuit(quitEvent), true);
    assert.equal(quitEvent.prevented, true);
    await tick();
    await tick();
    assert.equal(exam.isDestroyed(), true);
    assert.equal(controller.isActive(), false);
    assert.equal(main.visible, true);
    assert.equal(calls.filter((c) => c === 'clipboard-clear').length, 2);
    for (const c of ['menu-restored', 'shortcuts-on', 'focus-portal']) assert.ok(calls.includes(c), c);
    assert.equal(controller.interceptQuit({ preventDefault() {} }), false);
    // Plus restreinte après fermeture.
    assert.equal(controller.isExamWebContents(exam.webContents), false);
  });

  it('finish() closes without asking', async () => {
    const { exam } = openExam();
    controller.finish(examEvent(exam));
    await tick();
    assert.equal(exam.isDestroyed(), true);
    assert.equal(calls.some((c) => c[0] === 'dialog'), false);
  });

  it('unavailable without key', () => {
    const c = createExamModeController({
      BrowserWindow: FakeWindow,
      windows: { getAllWindows: () => [] },
      Menu: {},
      dialog: {},
      clipboard: { clear() {} },
      getPortalOrigin: () => PORTAL,
      getAttestationKey: () => null,
      isAvailable: () => false,
      preloadPath: 'x',
      appVersion: '1',
      platform: 'linux',
      loadUrl: () => undefined,
      ipcGate: gate,
    });
    assert.deepEqual(c.start({ url: EXAM, challenge: CHALLENGE }), { ok: false, error: 'unavailable' });
  });
});

describe('exam mode: preload and wiring', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

  it('the exam preload exposes only examMode', () => {
    const preload = read('src/exam-window/exam-preload.js');
    for (const forbidden of ['hostOps', 'codeWorkspace', 'codeHarness', 'browserTabs', 'passwords', 'autofill', 'downloads', 'driveSync', 'vault', 'tabWindows', 'tray', 'notify', 'agentAction']) {
      assert.doesNotMatch(preload, new RegExp(`\\b${forbidden}\\s*:`), forbidden);
    }
    assert.match(preload, /exposeInMainWorld\('lascoDesktop', Object\.freeze\(\{ examMode \}\)\)/);
    assert.doesNotMatch(preload, /LASCO_EXAM_ATTESTATION_KEY|createHmac/, 'never the key in the renderer');
    for (const name of ['getAttestation', 'onIncident', 'finish', 'active: true']) assert.match(preload, new RegExp(name));
  });

  it('the exam window is never a portal window', () => {
    const win = read('src/exam-window/window.js');
    assert.doesNotMatch(win, /portalWindows\.(set|get|has)/);
    const main = read('src/main.js');
    assert.match(main, /exam-mode-start[\s\S]{0,120}downloadsSender\(event\)/);
    assert.match(main, /interceptQuit\(event\)/);
    assert.match(main, /refuse: \(wc\) =>/);
  });

  it('the portal bridge exposes examMode.available and start', () => {
    const preload = read('src/preload.js');
    assert.match(preload, /examMode: Object\.freeze\(\{\s*available: process\.argv\.includes\('--lasco-exam-available'\),\s*start:/);
  });

  it('the generated key module is git-ignored', () => {
    assert.match(read('.gitignore'), /^src\/exam-window\/attestation-key\.generated\.js$/m);
  });
});
