'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const {
  createCardAutofillController,
  cardFieldTypeOf,
  cardValueFor,
  cardFillScript,
  cleanCardValue,
  cleanSuggestions,
  isPaymentFrameHost,
  CARD_PAGE_CHANNELS,
} = require('../src/browser-tabs/card-autofill');
const { PRIVATE_DENIED_TAB_METHODS } = require('../src/private-window/rules');

const CARD = { number: '4242424242424242', holder: 'Ana Martin', expMonth: '07', expYear: '2027', cvc: '123' };

describe('card fields', () => {
  it('reads autocomplete first, then names and labels in several languages', () => {
    assert.equal(cardFieldTypeOf({ autocomplete: 'cc-number' }), 'number');
    assert.equal(cardFieldTypeOf({ autocomplete: 'section-pay billing cc-exp' }), 'exp');
    assert.equal(cardFieldTypeOf({ autocomplete: 'cc-csc' }), 'cvc');
    assert.equal(cardFieldTypeOf({ name: 'cardnumber' }), 'number');
    assert.equal(cardFieldTypeOf({ label: 'Numéro de carte' }), 'number');
    assert.equal(cardFieldTypeOf({ placeholder: 'MM / AA' }), 'exp');
    assert.equal(cardFieldTypeOf({ name: 'exp_month' }), 'expMonth');
    assert.equal(cardFieldTypeOf({ name: 'expiry-year' }), 'expYear');
    assert.equal(cardFieldTypeOf({ label: 'Cryptogramme visuel' }), 'cvc');
    assert.equal(cardFieldTypeOf({ label: 'Titulaire de la carte' }), 'holder');
    assert.equal(cardFieldTypeOf({ name: 'coupon_code' }), null);
    assert.equal(cardFieldTypeOf({ autocomplete: 'email', name: 'card' }), null);
    assert.equal(cardFieldTypeOf({ type: 'checkbox', name: 'cardnumber' }), null);
  });

  it('the page runtime uses the same classifier', () => {
    const preload = fs.readFileSync(path.join(__dirname, '../src/browser-tabs/password-preload.js'), 'utf8');
    const body = (source) => source.slice(source.indexOf('function cardFieldTypeOf'), source.indexOf('// card-field:end'));
    const main = fs.readFileSync(path.join(__dirname, '../src/browser-tabs/card-autofill.js'), 'utf8');
    assert.equal(body(preload), body(main));
  });

  it('writes the expiry the way the field expects', () => {
    assert.equal(cardValueFor('exp', CARD, { placeholder: 'MM/YY' }), '07/27');
    assert.equal(cardValueFor('exp', CARD, { placeholder: 'MM/AAAA' }), '07/2027');
    assert.equal(cardValueFor('exp', CARD, { placeholder: 'MM / YY' }), '07 / 27');
    assert.equal(cardValueFor('expYear', CARD, { maxLength: 2 }), '27');
    assert.equal(cardValueFor('expYear', CARD, {}), '2027');
    assert.equal(cardValueFor('cvc', CARD, {}), '123');
  });

  it('recognizes payment frames by registrable domain', () => {
    assert.equal(isPaymentFrameHost('js.stripe.com'), true);
    assert.equal(isPaymentFrameHost('checkoutshopper-live.adyen.com'), true);
    assert.equal(isPaymentFrameHost('stripe.com.evil.io'), false);
    assert.equal(isPaymentFrameHost('example.com'), false);
  });

  it('keeps suggestions free of card numbers and cleans fill values', () => {
    const [card] = cleanSuggestions([{ id: 'c1', label: 'Pro', brand: 'VISA', last4: '4242424242424242', expiry: '07/27', number: CARD.number }]);
    assert.deepEqual(card, { id: 'c1', label: 'Pro', brand: 'visa', last4: '', expiry: '07/27', expired: false });
    assert.equal(cleanCardValue({ number: '1234' }), null);
    assert.deepEqual(cleanCardValue({ number: '4242 4242 4242 4242', expMonth: '7', expYear: '27', cvc: '12a' }), {
      number: '4242424242424242',
      expMonth: '07',
      expYear: '2027',
    });
  });
});

function setup() {
  const events = [];
  const shown = [];
  const frames = [];
  let clock = 1_000_000;
  const urls = new Map([['t1', 'https://shop.example.com/checkout']]);
  const controller = createCardAutofillController({
    emit: (channel, payload) => events.push({ channel, payload }),
    getTabUrl: (tabId) => urls.get(tabId) || '',
    sendToTab: () => true,
    fillFrames: async (tabId, target) => {
      frames.push({ tabId, ...target });
      return { filled: 3, types: ['number', 'exp', 'cvc', 'bogus'] };
    },
    popover: {
      show: (tabId, rect, model, onChoose) => shown.push({ tabId, model, onChoose }),
      hide: () => undefined,
      key: () => undefined,
      isFocused: () => false,
    },
    now: () => clock,
    setTimer: () => 1,
    clearTimer: () => undefined,
  });
  controller.setCards({ enabled: true, cards: [{ id: 'c1', label: 'Perso', brand: 'visa', last4: '4242', expiry: '07/27' }] });
  const choose = (frameHost) => {
    controller.onMessage('t1', 'https://shop.example.com/checkout', 'lasco-cc:field', {
      fieldType: 'number',
      rect: { x: 1, y: 2, width: 100, height: 20 },
      ...(frameHost ? { frameHost } : {}),
    });
    shown[shown.length - 1].onChoose({ type: 'fill', id: 'c1' });
    return events.filter((e) => e.channel === 'browser-tab-card-fill-request').pop().payload;
  };
  return { controller, events, shown, frames, urls, choose, tick: (ms) => (clock += ms) };
}

describe('card autofill controller', () => {
  it('shows the cards without their number, and asks the portal after a choice', () => {
    const { shown, choose } = setup();
    const request = choose('js.stripe.com');
    assert.equal(shown[0].model.items[0].label, 'Perso · •••• 4242');
    assert.ok(!JSON.stringify(shown[0].model).includes('4242424242424242'));
    assert.equal(request.cardId, 'c1');
    assert.equal(request.host, 'shop.example.com');
    assert.equal(request.frameHost, 'js.stripe.com');
    assert.match(request.requestId, /^[0-9a-f-]{36}$/);
  });

  it('fills once, for that request only', async () => {
    const { controller, frames, choose } = setup();
    const { requestId } = choose('js.stripe.com');
    const result = await controller.fill({ tabId: 't1', host: 'shop.example.com', requestId, card: CARD });
    assert.deepEqual(result, { ok: true, filled: 3, types: ['number', 'exp', 'cvc'] });
    assert.equal(frames[0].frameHost, 'js.stripe.com');
    assert.ok(frames[0].script.includes(CARD.number));
    assert.deepEqual(await controller.fill({ tabId: 't1', host: 'shop.example.com', requestId, card: CARD }), {
      ok: false,
      error: 'unknown-request',
    });
  });

  it('refuses an unknown, expired or foreign request, another site, and an invalid card', async () => {
    const { controller, frames, choose, urls, tick } = setup();
    assert.deepEqual(await controller.fill({ tabId: 't1', host: 'shop.example.com', requestId: 'nope', card: CARD }), { ok: false, error: 'unknown-request' });
    let { requestId } = choose();
    assert.deepEqual(await controller.fill({ tabId: 't2', host: 'shop.example.com', requestId, card: CARD }), { ok: false, error: 'unknown-request' });
    ({ requestId } = choose());
    tick(2 * 60 * 1000 + 1);
    assert.deepEqual(await controller.fill({ tabId: 't1', host: 'shop.example.com', requestId, card: CARD }), { ok: false, error: 'unknown-request' });
    ({ requestId } = choose());
    urls.set('t1', 'https://evil.example.org/pay');
    assert.deepEqual(await controller.fill({ tabId: 't1', host: 'shop.example.com', requestId, card: CARD }), { ok: false, error: 'host-mismatch' });
    urls.set('t1', 'https://shop.example.com/checkout');
    ({ requestId } = choose());
    assert.deepEqual(await controller.fill({ tabId: 't1', host: 'shop.example.com', requestId, card: { number: '12' } }), { ok: false, error: 'invalid-card' });
    assert.equal(frames.length, 0);
  });

  it('a navigation or setCards(false) forgets pending requests', async () => {
    const { controller, choose } = setup();
    let { requestId } = choose();
    controller.onNavigate('t1');
    assert.equal((await controller.fill({ tabId: 't1', host: 'shop.example.com', requestId, card: CARD })).error, 'unknown-request');
    ({ requestId } = choose());
    controller.setCards({ enabled: false });
    assert.equal((await controller.fill({ tabId: 't1', host: 'shop.example.com', requestId, card: CARD })).error, 'unknown-request');
  });

  it('« Gérer les cartes… » goes to the portal', () => {
    const { controller, shown, events } = setup();
    controller.onMessage('t1', 'https://shop.example.com/checkout', 'lasco-cc:field', { fieldType: 'cvc', rect: { x: 0, y: 0, width: 1, height: 1 } });
    shown[0].onChoose({ type: 'manage' });
    assert.deepEqual(events.pop(), { channel: 'browser-tab-card-action', payload: { tabId: 't1', host: 'shop.example.com', action: 'manage' } });
  });

  it('nothing on plain http pages, and closed to private windows', () => {
    const { controller, shown } = setup();
    controller.onMessage('t1', 'http://shop.example.com/', 'lasco-cc:field', { fieldType: 'number', rect: { x: 0, y: 0, width: 1, height: 1 } });
    assert.equal(shown.length, 0);
    assert.deepEqual(CARD_PAGE_CHANNELS, ['lasco-cc:field', 'lasco-cc:field-leave', 'lasco-cc:key']);
    for (const method of ['cardsSetCards', 'cardsFill']) {
      assert.ok(PRIVATE_DENIED_TAB_METHODS.has ? PRIVATE_DENIED_TAB_METHODS.has(method) : PRIVATE_DENIED_TAB_METHODS.includes(method));
    }
  });
});

describe('fill script (run in the frame)', () => {
  function frame(inputs, active) {
    class HTMLInputElement {
      constructor(attrs) {
        this.attrs = { ...attrs };
        this._value = attrs.value || '';
        this.events = [];
        this.tagName = 'INPUT';
        this.id = attrs.id || '';
        this.maxLength = attrs.maxlength || -1;
        this.form = attrs.form || null;
        this.labels = attrs.labelText ? [{ textContent: attrs.labelText }] : [];
        this.disabled = false;
        this.readOnly = false;
      }
      getAttribute(name) {
        return this.attrs[name] == null ? null : String(this.attrs[name]);
      }
      setAttribute(name, value) {
        this.attrs[name] = value;
      }
      getBoundingClientRect() {
        return { width: 100, height: 20 };
      }
      closest() {
        return null;
      }
      dispatchEvent(event) {
        this.events.push(event.type);
      }
      focus() {}
    }
    Object.defineProperty(HTMLInputElement.prototype, 'value', {
      get() {
        return this._value;
      },
      set(v) {
        this._value = v;
      },
    });
    const elements = inputs.map((attrs) => new HTMLInputElement(attrs));
    const context = {
      HTMLInputElement,
      HTMLTextAreaElement: class {},
      Event: class {
        constructor(type) {
          this.type = type;
        }
      },
      getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
      document: { querySelectorAll: () => elements, activeElement: active == null ? null : elements[active] },
    };
    return { elements, run: (card) => JSON.parse(JSON.stringify(vm.runInNewContext(cardFillScript(card), context))) };
  }

  it('fills the card fields of the frame, marks them and never submits', () => {
    const { elements, run } = frame(
      [
        { autocomplete: 'cc-number' },
        { autocomplete: 'cc-exp', placeholder: 'MM / YY' },
        { autocomplete: 'cc-csc' },
        { name: 'email', value: 'ana@example.com' },
      ],
      0,
    );
    const result = run(CARD);
    assert.deepEqual(result, { filled: 3, types: ['number', 'exp', 'cvc'] });
    assert.deepEqual(elements.map((el) => el.value), ['4242424242424242', '07 / 27', '123', 'ana@example.com']);
    assert.equal(elements[0].getAttribute('data-lasco-autofill'), 'card');
    assert.deepEqual(elements[0].events, ['input', 'change']);
    assert.equal(elements[3].getAttribute('data-lasco-autofill'), null);
  });

  it('keeps a value the person already typed (except in the field that opened the popover)', () => {
    const { elements, run } = frame([{ autocomplete: 'cc-number', value: '4000' }, { autocomplete: 'cc-name', value: 'Moi' }], 0);
    run(CARD);
    assert.equal(elements[0].value, '4242424242424242');
    assert.equal(elements[1].value, 'Moi');
  });

  it('no card field: nothing filled', () => {
    const { run } = frame([{ name: 'email' }], null);
    assert.deepEqual(run(CARD), { filled: 0, types: [] });
  });
});
