'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { normalizePromptOptions, permissionIcon, createPromptModal } = require('../src/prompt-modal/prompt-modal');

describe('normalizePromptOptions', () => {
  it('keeps the showMessageBox contract and adds the Lasco roles', () => {
    const view = normalizePromptOptions({
      message: 'www.leboncoin.fr souhaite connaître votre position',
      detail: 'Votre choix est retenu pour ce site.',
      buttons: ['Autoriser', 'Bloquer', 'Ignorer'],
      defaultId: 2,
      cancelId: 2,
      primaryId: 0,
      icon: 'location',
    });
    assert.equal(view.title, 'www.leboncoin.fr souhaite connaître votre position');
    assert.deepEqual(view.buttons.map((b) => b.role), ['primary', 'default', 'default']);
    assert.equal(view.defaultId, 2);
    assert.equal(view.cancelId, 2);
    assert.equal(view.icon, 'location');
    assert.equal(view.detailBlock, false);
    assert.equal(view.checkbox, null);
  });

  it('falls back on safe indexes and drops unknown icons', () => {
    const view = normalizePromptOptions({ buttons: ['Oui', 'Non'], defaultId: 9, cancelId: -1, icon: '<img>' });
    assert.equal(view.defaultId, 0);
    assert.equal(view.cancelId, 1);
    assert.equal(view.icon, null);
    assert.equal(normalizePromptOptions({ type: 'warning' }).icon, 'warning');
    assert.deepEqual(normalizePromptOptions({}).buttons, [{ label: 'OK', role: 'default' }]);
  });

  it('marks multi-line details as a block and keeps the checkbox', () => {
    const view = normalizePromptOptions({
      message: 'Un agent demande à modifier vos fichiers',
      detail: 'Agent : Lasco AI\nOpération : Déplacer',
      buttons: ['Refuser', 'Autoriser une fois'],
      destructiveId: 1,
      checkboxLabel: 'Toujours autoriser',
      checkboxChecked: true,
    });
    assert.equal(view.detailBlock, true);
    assert.equal(view.buttons[1].role, 'danger');
    assert.deepEqual(view.checkbox, { label: 'Toujours autoriser', checked: true });
  });
});

describe('permissionIcon', () => {
  it('maps site permissions to pictograms', () => {
    assert.equal(permissionIcon('geolocation'), 'location');
    assert.equal(permissionIcon(['microphone', 'camera']), 'camera-microphone');
    assert.equal(permissionIcon('unknown'), null);
  });
});

function fakeElectron() {
  const ipc = { handlers: new Map(), listeners: new Map() };
  const ipcMain = {
    handle: (channel, fn) => ipc.handlers.set(channel, fn),
    on: (channel, fn) => ipc.listeners.set(channel, fn),
  };
  let nextId = 1;
  const views = [];
  class WebContentsView {
    constructor() {
      const wc = new EventEmitter();
      wc.id = nextId++;
      wc.mainFrame = { url: 'file:///app/src/prompt-modal/prompt.html' };
      wc.destroyed = false;
      wc.isDestroyed = () => wc.destroyed;
      wc.close = () => {
        wc.destroyed = true;
      };
      wc.focus = () => {};
      wc.setWindowOpenHandler = () => {};
      wc.loadFile = async () => {};
      this.webContents = wc;
      views.push(this);
    }
    setBackgroundColor() {}
    setBounds() {}
  }
  const native = [];
  const dialog = {
    showMessageBox: async (...args) => {
      native.push(args);
      return { response: 0, checkboxChecked: false };
    },
  };
  function window({ visible = true } = {}) {
    const win = new EventEmitter();
    win.children = new Set();
    win.isDestroyed = () => false;
    win.isVisible = () => visible;
    win.isMinimized = () => false;
    win.getContentSize = () => [800, 600];
    win.webContents = { isDestroyed: () => false, focus() {} };
    win.contentView = {
      addChildView: (v) => win.children.add(v),
      removeChildView: (v) => win.children.delete(v),
    };
    return win;
  }
  return { ipc, ipcMain, WebContentsView, views, dialog, native, window };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function answer(env, view, response, checkboxChecked = false) {
  const wc = view.webContents;
  env.ipc.listeners.get('prompt-modal-answer')({ sender: wc, senderFrame: wc.mainFrame }, { response, checkboxChecked });
}

describe('createPromptModal', () => {
  const make = (env) =>
    createPromptModal({
      WebContentsView: env.WebContentsView,
      ipcMain: env.ipcMain,
      dialog: env.dialog,
      htmlPath: '/app/prompt.html',
      preloadPath: '/app/prompt-preload.js',
    });

  it('draws the question above the window and returns the answer', async () => {
    const env = fakeElectron();
    const win = env.window();
    const pending = make(env).show(win, { message: 'Q', buttons: ['A', 'B'], checkboxLabel: 'C' });
    await tick();
    const [view] = env.views;
    assert.ok(win.children.has(view));
    const wc = view.webContents;
    const info = await env.ipc.handlers.get('prompt-modal-info')({ sender: wc, senderFrame: wc.mainFrame });
    assert.equal(info.title, 'Q');
    answer(env, view, 1, true);
    assert.deepEqual(await pending, { response: 1, checkboxChecked: true });
    assert.equal(win.children.size, 0);
    assert.equal(wc.isDestroyed(), true);
  });

  it('ignores answers from another sender or a sub-frame', async () => {
    const env = fakeElectron();
    const win = env.window();
    const prompt = make(env);
    const pending = prompt.show(win, { buttons: ['A', 'B'], cancelId: 1 });
    await tick();
    const wc = env.views[0].webContents;
    const stranger = { id: wc.id, mainFrame: wc.mainFrame };
    env.ipc.listeners.get('prompt-modal-answer')({ sender: stranger, senderFrame: wc.mainFrame }, { response: 0 });
    env.ipc.listeners.get('prompt-modal-answer')({ sender: wc, senderFrame: { url: 'file:///x' } }, { response: 0 });
    const info = await env.ipc.handlers.get('prompt-modal-info')({ sender: stranger, senderFrame: wc.mainFrame });
    assert.equal(info, null);
    answer(env, env.views[0], 42);
    assert.deepEqual(await pending, { response: 1, checkboxChecked: false });
  });

  it('shows one question at a time per window', async () => {
    const env = fakeElectron();
    const win = env.window();
    const prompt = make(env);
    const first = prompt.show(win, { buttons: ['A', 'B'] });
    const second = prompt.show(win, { buttons: ['C', 'D'] });
    await tick();
    assert.equal(env.views.length, 1);
    answer(env, env.views[0], 0);
    assert.equal((await first).response, 0);
    await tick();
    assert.equal(env.views.length, 2);
    answer(env, env.views[1], 1);
    assert.equal((await second).response, 1);
  });

  it('cancels on abort and when the window closes', async () => {
    const env = fakeElectron();
    const win = env.window();
    const prompt = make(env);
    const controller = new AbortController();
    const aborted = prompt.show(win, { buttons: ['A', 'B'], cancelId: 0, signal: controller.signal });
    await tick();
    controller.abort();
    assert.equal((await aborted).response, 0);
    const closed = prompt.show(win, { buttons: ['A', 'B'], cancelId: 1 });
    await tick();
    win.emit('closed');
    assert.equal((await closed).response, 1);
  });

  it('uses the native dialog when the window cannot be seen, without the Lasco-only options', async () => {
    const env = fakeElectron();
    const prompt = make(env);
    await prompt.show({ message: 'Sans fenêtre', primaryId: 0, icon: 'app' });
    await prompt.show(env.window({ visible: false }), { message: 'Cachée', site: 'x.fr' });
    assert.equal(env.views.length, 0);
    assert.equal(env.native.length, 2);
    assert.deepEqual(env.native[0], [{ message: 'Sans fenêtre' }]);
    assert.equal(env.native[1][1].site, undefined);
  });
});
