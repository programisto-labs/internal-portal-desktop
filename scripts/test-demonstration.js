'use strict';

/**
 * Mode apprentissage du portail (docs/demonstration.md) : runtime de page (password-preload.js, joué sur un
 * faux document) et contrôleur du processus principal (src/browser-tabs/demonstration.js).
 */
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {
  createDemonstrationController,
  sanitizeGesture,
  DEMONSTRATION_PAGE_CHANNELS,
  ACTION_CHANNEL,
  RECORDING_PAGE_CHANNEL,
  MAX_RECORDING_MS,
} = require('../src/browser-tabs/demonstration');
const { isSensitiveField } = require('../src/browser-tabs/agent-cdp');
const { PRIVATE_DENIED_TAB_METHODS } = require('../src/private-window/rules');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* ---------------------------------------------------------------- faux DOM (juste ce que le runtime lit) */

class FakeElement {
  constructor(tagName, attributes = {}, props = {}) {
    this.tagName = tagName.toUpperCase();
    this.attributes = { ...attributes };
    this.parentElement = null;
    this.labels = [];
    this.innerText = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.isContentEditable = false;
    Object.assign(this, props);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  append(child) {
    child.parentElement = this;
    return child;
  }
}

function fakeDocument() {
  const listeners = {};
  const byId = new Map();
  return {
    addEventListener(type, handler, capture) {
      assert.equal(capture, true, `${type} listener in capture phase`);
      (listeners[type] = listeners[type] || []).push(handler);
    },
    getElementById: (id) => byId.get(id) || null,
    register(el) {
      if (el.getAttribute('id')) byId.set(el.getAttribute('id'), el);
      return el;
    },
    fire(type, target, extra = {}) {
      const event = { type, target, isTrusted: true, button: 0, ...extra };
      for (const handler of listeners[type] || []) handler(event);
    },
  };
}

function loadRecorder() {
  const source = read('src/browser-tabs/password-preload.js');
  const start = source.indexOf('// demonstration:start');
  const end = source.indexOf('// demonstration:end');
  assert.ok(start > 0 && end > start, 'demonstration markers in password-preload.js');
  const context = vm.createContext({});
  vm.runInContext(`${source.slice(start, end)}\nthis.installDemonstrationRecorder = installDemonstrationRecorder;`, context);
  return context.installDemonstrationRecorder;
}

const installDemonstrationRecorder = loadRecorder();

/** Une page d'inscription : nom, e-mail, mot de passe, carte, pays, case, bouton. */
function signupPage(doc) {
  const form = doc.register(new FakeElement('form', { name: 'signup' }));
  const field = (attributes, label) => {
    const el = form.append(doc.register(new FakeElement('input', attributes)));
    if (label) el.labels = [{ innerText: label }];
    return el;
  };
  const name = field({ type: 'text', name: 'fullname', autocomplete: 'name' }, 'Nom complet');
  const email = field({ type: 'email', name: 'email' }, 'E-mail');
  const password = field({ type: 'password', name: 'pw' }, 'Mot de passe');
  const card = field({ type: 'text', autocomplete: 'cc-number' }, 'Numéro de carte');
  const iban = field({ type: 'text', name: 'iban' }, 'Compte');
  const otp = field({ type: 'text', autocomplete: 'one-time-code' }, 'Code reçu');
  const country = form.append(new FakeElement('select', { name: 'country' }, {
    labels: [{ innerText: 'Pays' }],
    options: [
      { text: 'Belgique', value: 'BE', selected: false },
      { text: 'France', value: 'FR', selected: true },
    ],
  }));
  const terms = field({ type: 'checkbox', name: 'terms' }, 'J’accepte les conditions');
  const button = form.append(new FakeElement('button', { type: 'submit' }, { innerText: 'Créer le compte' }));
  const label = button.append(new FakeElement('span', {}, { innerText: 'Créer le compte' }));
  return { form, name, email, password, card, iban, otp, country, terms, button, label };
}

/** Saisie au clavier : une frappe = un `input` ; `change` à la sortie du champ. */
function type(doc, el, text) {
  for (const char of text) {
    el.value += char;
    doc.fire('input', el);
  }
}

describe('demonstration page runtime', () => {
  let doc;
  let sent;
  let recorder;
  let page;

  beforeEach(() => {
    doc = fakeDocument();
    sent = [];
    recorder = installDemonstrationRecorder({ doc, send: (payload) => sent.push(payload) });
    page = signupPage(doc);
  });

  const simple = () => sent.map(({ action, target, value }) => (value === undefined ? { action, target } : { action, target, value }));

  it('sends nothing until the portal starts recording, and nothing after it stops', () => {
    type(doc, page.name, 'Ana');
    doc.fire('change', page.name);
    doc.fire('click', page.label);
    assert.deepEqual(sent, []);
    recorder.setActive(true);
    recorder.setActive(false);
    doc.fire('click', page.label);
    assert.deepEqual(sent, []);
  });

  it('relays a whole sign-up in order, one fill per field, never a sensitive value', () => {
    recorder.setActive(true);
    type(doc, page.name, 'Ana Martin');
    doc.fire('change', page.name);
    type(doc, page.email, 'ana@example.com');
    doc.fire('change', page.email);
    type(doc, page.password, 'hunter2!');
    doc.fire('change', page.password);
    type(doc, page.card, '4242424242424242');
    doc.fire('change', page.card);
    type(doc, page.iban, 'FR7630006000011234567890189');
    doc.fire('change', page.iban);
    type(doc, page.otp, '123456');
    doc.fire('change', page.otp);
    doc.fire('change', page.country);
    page.terms.checked = true;
    doc.fire('change', page.terms);
    doc.fire('click', page.label);
    doc.fire('submit', page.form, { submitter: page.button });

    assert.deepEqual(simple(), [
      { action: 'fill', target: 'textbox Nom complet', value: 'Ana Martin' },
      { action: 'fill', target: 'textbox E-mail', value: 'ana@example.com' },
      { action: 'fill', target: 'textbox Mot de passe' },
      { action: 'fill', target: 'textbox Numéro de carte' },
      { action: 'fill', target: 'textbox Compte' },
      { action: 'fill', target: 'textbox Code reçu' },
      { action: 'select', target: 'combobox Pays', value: 'France' },
      { action: 'check', target: 'checkbox J’accepte les conditions', value: 'true' },
      { action: 'click', target: 'button Créer le compte' },
      { action: 'submit', target: 'form signup' },
    ]);
    for (const secret of ['hunter2!', '4242424242424242', 'FR7630006000011234567890189', '123456']) {
      assert.ok(!JSON.stringify(sent).includes(secret), `${secret} never leaves the page`);
    }
    assert.equal(sent.filter((payload) => payload.sensitive).length, 4);
  });

  it('Enter: the typed text first, then the key, and no second fill from the change that follows', () => {
    recorder.setActive(true);
    const search = doc.register(new FakeElement('input', { type: 'search', 'aria-label': 'Rechercher' }));
    type(doc, search, 'factures mars');
    doc.fire('keydown', search, { key: 'Enter' });
    doc.fire('change', search);
    assert.deepEqual(simple(), [
      { action: 'fill', target: 'searchbox Rechercher', value: 'factures mars' },
      { action: 'key', target: 'searchbox Rechercher', value: 'Enter' },
    ]);
  });

  it('Enter in a password field: the key without any value', () => {
    recorder.setActive(true);
    type(doc, page.password, 'secret');
    doc.fire('keydown', page.password, { key: 'Enter' });
    assert.deepEqual(simple(), [
      { action: 'fill', target: 'textbox Mot de passe' },
      { action: 'key', target: 'textbox Mot de passe' },
    ]);
  });

  it('ignores untrusted events, other buttons, other keys, textareas on Enter and non-actionable clicks', () => {
    recorder.setActive(true);
    page.name.value = 'Script';
    doc.fire('change', page.name, { isTrusted: false });
    doc.fire('click', page.label, { isTrusted: false });
    doc.fire('submit', page.form, { isTrusted: false });
    doc.fire('click', page.label, { button: 2 });
    doc.fire('keydown', page.name, { key: 'a' });
    const notes = new FakeElement('textarea', { name: 'notes' });
    doc.fire('keydown', notes, { key: 'Enter' });
    const div = new FakeElement('div', {}, { innerText: 'Texte' });
    doc.fire('click', div);
    // Un clic dans un champ ou sur son libellé : la saisie ou la case envoie son propre geste.
    doc.fire('click', page.name);
    doc.fire('click', new FakeElement('label', {}, { innerText: 'Pays' }));
    assert.deepEqual(sent, []);
  });

  it('names links, ARIA buttons and labelled elements like the accessibility tree', () => {
    recorder.setActive(true);
    const heading = doc.register(new FakeElement('span', { id: 'h1' }, { innerText: 'Exporter   en CSV' }));
    const link = new FakeElement('a', { href: '/invoices' }, { innerText: 'Factures' });
    const icon = link.append(new FakeElement('svg'));
    const aria = new FakeElement('div', { role: 'button', 'aria-labelledby': 'h1' });
    const long = new FakeElement('button', {}, { innerText: 'x'.repeat(300) });
    doc.fire('click', icon);
    doc.fire('click', aria);
    doc.fire('click', long);
    assert.deepEqual(simple().slice(0, 2), [
      { action: 'click', target: 'link Factures' },
      { action: 'click', target: 'button Exporter en CSV' },
    ]);
    assert.ok(heading);
    assert.ok(sent[2].target.length <= 120);
  });

  it('caps values at 200 characters and keeps an autofilled value on the device', () => {
    recorder.setActive(true);
    const comment = new FakeElement('textarea', { name: 'comment' }, { labels: [{ innerText: 'Commentaire' }] });
    type(doc, comment, 'a'.repeat(500));
    doc.fire('change', comment);
    assert.equal(sent[0].value.length, 200);
    const city = new FakeElement('input', { type: 'text', name: 'city', 'data-lasco-autofill': 'address' });
    city.value = 'Paris';
    doc.fire('change', city);
    assert.equal(sent[1].value, undefined);
  });

  it('rich editors: one fill when the zone loses the focus, with its final text', () => {
    recorder.setActive(true);
    const editor = new FakeElement('div', { contenteditable: 'true', 'aria-label': 'Message' }, { isContentEditable: true, innerText: '' });
    const paragraph = editor.append(new FakeElement('p', {}, { isContentEditable: true }));
    doc.fire('focusin', paragraph);
    editor.innerText = 'Bonjour, voici la facture.';
    doc.fire('focusout', paragraph);
    doc.fire('focusin', paragraph);
    doc.fire('focusout', paragraph);
    assert.deepEqual(simple(), [{ action: 'fill', target: 'textbox Message', value: 'Bonjour, voici la facture.' }]);
  });

  it('a file input never sends the local file name', () => {
    recorder.setActive(true);
    const upload = new FakeElement('input', { type: 'file', name: 'doc' }, { value: 'C:\\fakepath\\bulletin-salaire.pdf' });
    doc.fire('change', upload);
    assert.deepEqual(simple(), [{ action: 'fill', target: 'textbox doc' }]);
  });

  it('classifies sensitive fields exactly like the agents (agent-cdp isSensitiveField)', () => {
    const cases = [
      { __tag: 'input', type: 'password' },
      { __tag: 'input', type: 'text', autocomplete: 'cc-number' },
      { __tag: 'input', type: 'text', autocomplete: 'section-pay billing cc-csc' },
      { __tag: 'input', type: 'text', autocomplete: 'one-time-code' },
      { __tag: 'input', type: 'text', autocomplete: 'new-password' },
      { __tag: 'input', type: 'text', name: 'iban' },
      { __tag: 'input', type: 'text', name: 'card_number' },
      { __tag: 'input', type: 'text', placeholder: 'Numéro de carte' },
      { __tag: 'input', type: 'text', 'aria-label': 'Code de vérification' },
      { __tag: 'input', type: 'tel', name: 'pin' },
      { __tag: 'input', type: 'text', 'data-lasco-autofill': 'card' },
      { __tag: 'div', contenteditable: 'true', 'aria-label': 'Mot de passe' },
      { __tag: 'input', type: 'checkbox', name: 'password_remember' },
      { __tag: 'input', type: 'text', name: 'email' },
      { __tag: 'input', type: 'text', name: 'pinterest' },
      { __tag: 'select', name: 'iban' },
      { __tag: 'textarea', name: 'notes' },
    ];
    const recorderForCheck = installDemonstrationRecorder({ doc: null, send: () => undefined });
    for (const attributes of cases) {
      assert.equal(recorderForCheck.sensitiveField(attributes), isSensitiveField(attributes), JSON.stringify(attributes));
    }
  });
});

/* ---------------------------------------------------------------- processus principal */

describe('demonstration controller (main process)', () => {
  let events;
  let toTabs;
  let toTab;
  let agentTabs;
  let clock;
  let timers;
  let controller;

  beforeEach(() => {
    events = [];
    toTabs = [];
    toTab = [];
    agentTabs = new Set();
    clock = 1000;
    timers = [];
    controller = createDemonstrationController({
      emit: (channel, payload) => events.push({ channel, payload }),
      sendToTabs: (channel, payload) => toTabs.push({ channel, payload }),
      sendToTab: (tabId, channel, payload) => toTab.push({ tabId, channel, payload }),
      isPortalUrl: (url) => url.startsWith('https://my.programisto.fr/'),
      isAgentControlled: (tabId) => agentTabs.has(tabId),
      now: () => clock,
      setTimer: (fn, ms) => {
        const timer = { fn, ms, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => {
        if (timer) timer.cleared = true;
      },
    });
  });

  const click = { action: 'click', target: 'button Envoyer', field: { __tag: 'button' } };

  it('drops gestures while not recording', () => {
    assert.equal(controller.onMessage('t1', 'https://crm.example.com/', click), false);
    assert.deepEqual(events, []);
  });

  it('turns every tab on and off, and tells a freshly loaded page while recording', () => {
    assert.deepEqual(controller.setRecording({ active: true }), { ok: true, active: true });
    assert.deepEqual(toTabs, [{ channel: RECORDING_PAGE_CHANNEL, payload: { active: true } }]);
    controller.setRecording({ active: true });
    assert.equal(toTabs.length, 1, 'no second broadcast');
    controller.onTabReady('t2');
    assert.deepEqual(toTab, [{ tabId: 't2', channel: RECORDING_PAGE_CHANNEL, payload: { active: true } }]);
    assert.deepEqual(controller.setRecording({ active: false }), { ok: true, active: false });
    assert.deepEqual(toTabs[1], { channel: RECORDING_PAGE_CHANNEL, payload: { active: false } });
    controller.onTabReady('t3');
    assert.equal(toTab.length, 1);
    assert.deepEqual(controller.setRecording({}), { ok: true, active: false });
  });

  it('a forgotten recording stops by itself', () => {
    controller.setRecording({ active: true });
    const timer = timers.find((t) => !t.cleared);
    assert.equal(timer.ms, MAX_RECORDING_MS);
    timer.fn();
    assert.equal(controller.isRecording(), false);
  });

  it('emits the contract fields in order: tabId, url, action, target, value', () => {
    controller.setRecording({ active: true });
    controller.onMessage('t1', 'https://user:pw@crm.example.com/contacts?id=4#new', {
      action: 'fill', target: 'textbox Société', value: 'Programisto', field: { __tag: 'input', type: 'text', name: 'company' },
    });
    controller.onMessage('t1', 'https://crm.example.com/contacts', click);
    assert.deepEqual(events, [
      {
        channel: ACTION_CHANNEL,
        payload: { tabId: 't1', url: 'https://crm.example.com/contacts?id=4#new', action: 'fill', target: 'textbox Société', value: 'Programisto' },
      },
      { channel: ACTION_CHANNEL, payload: { tabId: 't1', url: 'https://crm.example.com/contacts', action: 'click', target: 'button Envoyer' } },
    ]);
    assert.deepEqual(Object.keys(events[0].payload), ['tabId', 'url', 'action', 'target', 'value']);
  });

  it('nothing for portal pages, non-web pages, agent tabs or right after an agent action', async () => {
    controller.setRecording({ active: true });
    assert.equal(controller.onMessage('t1', 'https://my.programisto.fr/app/crm', click), false);
    assert.equal(controller.onMessage('t1', 'file:///etc/hosts', click), false);
    assert.equal(controller.onMessage('t1', 'chrome-extension://abc/popup.html', click), false);
    agentTabs.add('t2');
    assert.equal(controller.onMessage('t2', 'https://crm.example.com/', click), false);
    let during;
    await controller.duringAgentAction('t3', async () => {
      during = controller.onMessage('t3', 'https://crm.example.com/', click);
      return { ok: true };
    });
    assert.equal(during, false);
    clock += 100;
    assert.equal(controller.onMessage('t3', 'https://crm.example.com/', click), false, 'agent events still arriving');
    clock += 1000;
    assert.equal(controller.onMessage('t3', 'https://crm.example.com/', click), true);
    assert.equal(events.length, 1);
  });

  it('strips any value the page sent for a sensitive field (defense in depth)', () => {
    const fill = (field, value = 'leak') => sanitizeGesture({ action: 'fill', target: 'textbox X', value, field });
    assert.equal(fill({ __tag: 'input', type: 'password' }).value, undefined);
    assert.equal(fill({ __tag: 'input', autocomplete: 'cc-number' }).value, undefined);
    assert.equal(fill({ __tag: 'input', autocomplete: 'one-time-code' }).value, undefined);
    assert.equal(fill({ __tag: 'input', name: 'iban' }).value, undefined);
    assert.equal(fill({ __tag: 'input', 'data-lasco-autofill': 'address' }).value, undefined);
    assert.equal(sanitizeGesture({ action: 'fill', target: 'textbox X', value: 'leak', sensitive: true, field: {} }).value, undefined);
    assert.equal(fill({ __tag: 'input', name: 'company' }, 'Programisto').value, 'Programisto');
  });

  it('validates the gesture: known action, target, capped strings, no value on a click or submit', () => {
    assert.equal(sanitizeGesture({ action: 'navigate', target: 'x' }), null);
    assert.equal(sanitizeGesture({ action: 'click', target: '   ' }), null);
    assert.equal(sanitizeGesture(null), null);
    assert.equal(sanitizeGesture({ action: 'click', target: 'y'.repeat(400) }).target.length, 120);
    assert.equal(sanitizeGesture({ action: 'fill', target: 't', value: 'v'.repeat(400) }).value.length, 200);
    assert.deepEqual(sanitizeGesture({ action: 'submit', target: 'form x', value: 'nope' }), { action: 'submit', target: 'form x' });
    assert.deepEqual(sanitizeGesture({ action: 'check', target: 'checkbox A', value: 'true', extra: 1 }), { action: 'check', target: 'checkbox A', value: 'true' });
  });

  it('page runtime → main process: the gestures reach the portal in order', () => {
    controller.setRecording({ active: true });
    const doc = fakeDocument();
    const recorder = installDemonstrationRecorder({
      doc,
      send: (payload) => controller.onMessage('t9', 'https://shop.example.com/signup', JSON.parse(JSON.stringify(payload))),
    });
    recorder.setActive(true);
    const page = signupPage(doc);
    type(doc, page.email, 'ana@example.com');
    doc.fire('change', page.email);
    type(doc, page.password, 'hunter2!');
    doc.fire('keydown', page.password, { key: 'Enter' });
    doc.fire('submit', page.form);
    assert.deepEqual(
      events.map((e) => e.payload),
      [
        { tabId: 't9', url: 'https://shop.example.com/signup', action: 'fill', target: 'textbox E-mail', value: 'ana@example.com' },
        { tabId: 't9', url: 'https://shop.example.com/signup', action: 'fill', target: 'textbox Mot de passe' },
        { tabId: 't9', url: 'https://shop.example.com/signup', action: 'key', target: 'textbox Mot de passe' },
        { tabId: 't9', url: 'https://shop.example.com/signup', action: 'submit', target: 'form signup' },
      ],
    );
    assert.ok(!JSON.stringify(events).includes('hunter2!'));
  });
});

describe('demonstration bridge wiring', () => {
  it('the portal bridge exposes browserTabs.demonstration', () => {
    const preload = read('src/preload.js');
    assert.match(preload, /demonstration:\s*\{\s*setRecording: \(payload\) => invokeBrowserTab\('browser-demonstration-set-recording', payload\),\s*onAction: \(callback\) => subscribe\('browser-tab-demonstration-action', callback\),/);
    assert.equal(ACTION_CHANNEL, 'browser-tab-demonstration-action');
  });

  it('main routes the portal channel through tabManagerFor and the page channel through the IPC gate', () => {
    const main = read('src/main.js');
    assert.match(main, /'browser-demonstration-set-recording': 'demonstrationSetRecording'/);
    assert.match(main, /\.\.\.DEMONSTRATION_PAGE_CHANNELS,\n\s*\.\.\.ADBLOCK_PAGE_CHANNELS/);
    assert.deepEqual(DEMONSTRATION_PAGE_CHANNELS, ['lasco-demo:action']);
    const manager = read('src/browser-tabs/manager.js');
    assert.match(manager, /demonstrationSetRecording: \(payload\) => demonstration\.setRecording\(payload\)/);
    assert.match(manager, /channel === 'lasco-demo:action'\) demonstration\.onMessage\(tabId, frame\.url, payload\)/);
  });

  it('never in a private window', () => {
    assert.ok(PRIVATE_DENIED_TAB_METHODS.includes('demonstrationSetRecording'));
    // Fenêtre privée : pas de preload du tout, donc aucun runtime de page.
    assert.match(read('src/browser-tabs/manager.js'), /\.\.\.\(privateMode \? \{\} : \{ preload: PASSWORD_PRELOAD \}\)/);
  });
});
