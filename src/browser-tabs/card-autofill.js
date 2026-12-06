'use strict';

const crypto = require('crypto');
const { getDomain } = require('tldts-experimental');
const { passwordHostOf } = require('./passwords');

/**
 * Cartes bancaires des onglets web, côté processus principal (docs/form-autofill.md, « Payment cards ») :
 * même popover que les mots de passe et les adresses, sous les champs de carte d'une page ou d'un cadre de
 * paiement (Stripe, Adyen, Braintree…).
 *
 * - Le portail (fenêtre de confiance) pousse des **suggestions** seulement (surnom, réseau, 4 derniers
 *   chiffres, expiration), gardées en mémoire : jamais le numéro ni le cryptogramme.
 * - Un choix dans le popover (geste de la personne) crée une demande à usage unique (`requestId`, 2 min) et
 *   la passe au portail, qui vérifie l'identité de la personne, déchiffre la carte et appelle `fill` une
 *   fois. Desktop remplit le formulaire de l'hôte de la demande et des cadres de paiement de la page, marque
 *   les champs `data-lasco-autofill`, n'envoie jamais le formulaire et ne garde rien.
 * - Les agents n'y ont jamais accès : pas d'outil, et la saisie d'un agent dans un champ `cc-*` reste
 *   refusée (`sensitive-field`, agent-dom.js).
 */

const MAX_CARDS = 30;
const REQUEST_TTL_MS = 2 * 60 * 1000;
const BLUR_GRACE_MS = 150;
const POPOVER_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Enter', 'Escape']);
const OWNER = 'card';
const FIELD_TYPES = new Set(['number', 'holder', 'exp', 'expMonth', 'expYear', 'cvc']);
const DEFAULT_LABELS = { title: 'Cartes du Coffre', manage: 'Gérer les cartes…', expired: 'Expirée' };

/**
 * Hôtes des cadres de paiement reconnus (domaine enregistrable). Un cadre d'un autre hôte n'est rempli que si la
 * page l'a désigné en prenant le focus (`frameHost`) et qu'il porte des champs `cc-*`.
 */
const PAYMENT_FRAME_DOMAINS = new Set([
  'stripe.com',
  'stripe.network',
  'adyen.com',
  'braintreegateway.com',
  'braintree-api.com',
  'checkout.com',
  'mollie.com',
  'payplug.com',
  'payzen.eu',
  'lyra.com',
  'worldpay.com',
  'squareup.com',
  'recurly.com',
  'chargebee.com',
  'paddle.com',
  'paypal.com',
  'hipay.com',
  'stancer.com',
  'monei.com',
  'gocardless.com',
]);

function isPaymentFrameHost(host) {
  if (typeof host !== 'string' || !host) return false;
  const domain = getDomain(host, { allowPrivateDomains: false });
  return Boolean(domain) && PAYMENT_FRAME_DOMAINS.has(domain);
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max) : text;
}

/** Suggestions du portail : de quoi reconnaître une carte, rien de plus (un numéro complet est refusé). */
function cleanSuggestions(list) {
  return (Array.isArray(list) ? list : [])
    .filter((card) => card && typeof card.id === 'string' && card.id && card.id.length <= 64)
    .slice(0, MAX_CARDS)
    .map((card) => ({
      id: card.id,
      label: cleanText(card.label, 80),
      brand: cleanText(card.brand, 20).toLowerCase(),
      last4: /^\d{2,4}$/.test(String(card.last4 || '')) ? String(card.last4) : '',
      expiry: /^\d{2}\/\d{2,4}$/.test(String(card.expiry || '')) ? String(card.expiry) : '',
      expired: card.expired === true,
    }));
}

function cleanLabels(labels) {
  const out = { ...DEFAULT_LABELS };
  if (labels && typeof labels === 'object') {
    for (const key of Object.keys(DEFAULT_LABELS)) {
      const value = cleanText(labels[key], 120);
      if (value) out[key] = value;
    }
  }
  return out;
}

/** Valeur envoyée par le portail pour une demande : chiffres seulement, bornés. */
function cleanCardValue(card) {
  if (!card || typeof card !== 'object') return null;
  const number = String(card.number || '').replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(number)) return null;
  const out = { number };
  const holder = cleanText(card.holder, 120);
  if (holder) out.holder = holder;
  const month = String(card.expMonth || '');
  if (/^(0?[1-9]|1[0-2])$/.test(month)) out.expMonth = month.padStart(2, '0');
  const year = String(card.expYear || '');
  if (/^\d{4}$/.test(year)) out.expYear = year;
  else if (/^\d{2}$/.test(year)) out.expYear = `20${year}`;
  const cvc = String(card.cvc || '');
  if (/^\d{3,4}$/.test(cvc)) out.cvc = cvc;
  return out;
}

/** Lignes du popover : surnom · 4 derniers chiffres, expiration (ou « Expirée ») en dessous. */
function popoverRows(cards, labels) {
  return cards.slice(0, 8).map((card) => ({
    id: card.id,
    label: [card.label || card.brand.toUpperCase(), card.last4 ? `•••• ${card.last4}` : ''].filter(Boolean).join(' · '),
    sub: card.expired ? `${labels.expired}${card.expiry ? ` · ${card.expiry}` : ''}` : card.expiry,
    icon: 'card',
  }));
}

/* ------------------------------------------------------------------------------------------------
 * Script injecté dans le cadre à remplir (cadre principal de l'onglet et cadres de paiement) par
 * `WebFrameMain.executeJavaScript`. Autonome : les fonctions ci-dessous sont copiées par `toString()`.
 * ---------------------------------------------------------------------------------------------- */

// card-field:start
/** Type de champ de carte d'après ses attributs (`autocomplete` d'abord, puis nom, id, libellés). Copié dans password-preload.js. */
function cardFieldTypeOf(attrs) {
  const autocomplete = String(attrs.autocomplete || '').toLowerCase().trim().split(/\s+/).pop();
  const BY_AUTOCOMPLETE = {
    'cc-number': 'number',
    'cc-name': 'holder',
    'cc-given-name': 'holder',
    'cc-family-name': 'holder',
    'cc-exp': 'exp',
    'cc-exp-month': 'expMonth',
    'cc-exp-year': 'expYear',
    'cc-csc': 'cvc',
  };
  if (BY_AUTOCOMPLETE[autocomplete]) return BY_AUTOCOMPLETE[autocomplete];
  if (autocomplete && autocomplete !== 'on' && autocomplete !== 'off') return null;
  const type = String(attrs.type || '').toLowerCase();
  if (type && !['text', 'tel', 'number', 'select', 'password'].includes(type)) return null;
  const hint = [attrs.name, attrs.id, attrs.placeholder, attrs.ariaLabel, attrs.label, attrs.dataElement]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (!hint) return null;
  if (/coupon|promo|gift|cadeau|iban|bic\b|search|recherche/.test(hint)) return null;
  if (/cvc|cvv|csc|cvn|cryptogram|security.?code|code.?de.?s[ée]curit|card.?verification|card.?code|pr[üu]fnummer/.test(hint)) return 'cvc';
  if (/card.?holder|name.?on.?card|holder.?name|titulaire|nom.?sur.?la.?carte|nom.?du.?porteur|karteninhaber|titular/.test(hint)) return 'holder';
  if (/exp.*(month|mois|mm\b|monat|mes\b)|(month|mois|monat)\b.*exp|^cc.?month|card.?month/.test(hint)) return 'expMonth';
  if (/exp.*(year|ann[ée]e|yy|aa\b|jahr|a[ñn]o)|(year|ann[ée]e|jahr)\b.*exp|^cc.?year|card.?year/.test(hint)) return 'expYear';
  if (/expir|exp.?date|date.?d.?exp|valid.?(thru|until)|mm.?\/.?(yy|aa)|ablauf|caducidad|scadenza|vervaldatum/.test(hint)) return 'exp';
  if (/card.?num|cardnumber|cc.?num|credit.?card|num[ée]ro.?(de.?)?(la.?)?carte|num.?carte|kartennummer|n[úu]mero.?(de.?)?tarjeta|numero.?carta|kaartnummer|\bpan\b/.test(hint)) return 'number';
  return null;
}
// card-field:end

/** Expiration écrite comme le champ l'attend : « MM/AA » par défaut, « MM/AAAA » si le champ le demande. */
function formatCardExpiry(month, year, attrs) {
  if (!month || !year) return '';
  const hint = [attrs.placeholder, attrs.ariaLabel, attrs.label].filter(Boolean).join(' ').toLowerCase();
  const long = /yyyy|aaaa|jjjj/.test(hint) || (Number(attrs.maxLength) >= 7 && !/yy|aa/.test(hint));
  const separator = /\d{2}\s?-\s?\d{2}|mm\s?-\s?(yy|aa)/.test(hint) ? '-' : /\s\/\s/.test(attrs.placeholder || '') ? ' / ' : '/';
  return `${month}${separator}${long ? year : year.slice(2)}`;
}

/** Valeur d'un champ d'après son type (année sur deux chiffres si le champ n'en prend que deux). */
function cardValueFor(type, card, attrs) {
  if (type === 'number') return card.number;
  if (type === 'holder') return card.holder || '';
  if (type === 'cvc') return card.cvc || '';
  if (type === 'expMonth') return card.expMonth || '';
  if (type === 'expYear') {
    if (!card.expYear) return '';
    const short = Number(attrs.maxLength) === 2 || /\b(yy|aa)\b/.test(String(attrs.placeholder || '').toLowerCase());
    return short ? card.expYear.slice(2) : card.expYear;
  }
  if (type === 'exp') return formatCardExpiry(card.expMonth, card.expYear, attrs);
  return '';
}

/** Exécuté dans le cadre : remplit ses champs de carte vides (et celui qui a le focus), sans jamais envoyer. */
function fillCardFrame(card) {
  const attrsOf = (el) => {
    let label = '';
    if (el.labels && el.labels.length) label = el.labels[0].textContent || '';
    return {
      autocomplete: el.getAttribute('autocomplete') || '',
      type: el.tagName === 'SELECT' ? 'select' : el.getAttribute('type') || 'text',
      name: el.getAttribute('name') || '',
      id: el.id || '',
      placeholder: el.getAttribute('placeholder') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      label: label.trim().slice(0, 80),
      dataElement: el.getAttribute('data-elements-stable-field-name') || '',
      maxLength: el.maxLength > 0 ? el.maxLength : 0,
    };
  };
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const fields = [...document.querySelectorAll('input, select')]
    .filter((el) => !el.disabled && !el.readOnly && visible(el))
    .map((el) => ({ el, attrs: attrsOf(el) }))
    .map((f) => ({ ...f, type: cardFieldTypeOf(f.attrs) }))
    .filter((f) => f.type);
  if (fields.length === 0) return { filled: 0, types: [] };
  const active = document.activeElement;
  const anchor = fields.find((f) => f.el === active) || null;
  const scopeOf = (el) => el.form || el.closest('form') || document;
  const scope = anchor ? scopeOf(anchor.el) : scopeOf(fields[0].el);
  const targets = fields.filter((f) => scopeOf(f.el) === scope);
  const setValue = (el, value) => {
    if (el.tagName === 'SELECT') {
      const want = Number(value);
      const option = [...el.options].find((o) => {
        const n = Number(String(o.value).trim()) || Number(String(o.textContent).trim());
        return Number.isFinite(n) && n > 0 && (n === want || (want > 99 && n === want % 100));
      });
      if (!option) return false;
      el.value = option.value;
    } else {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.setAttribute('data-lasco-autofill', 'card');
    return true;
  };
  let filled = 0;
  const types = [];
  for (const field of targets) {
    if (field !== anchor && field.el.value && field.el.tagName !== 'SELECT') continue;
    const value = cardValueFor(field.type, card, field.attrs);
    if (!value) continue;
    if (setValue(field.el, value)) {
      filled += 1;
      if (!types.includes(field.type)) types.push(field.type);
    }
  }
  if (active && typeof active.focus === 'function') active.focus();
  return { filled, types };
}

/** Code à exécuter dans un cadre pour CETTE carte ; jamais gardé ni journalisé. */
function cardFillScript(card) {
  return `(() => { ${cardFieldTypeOf}\n${formatCardExpiry}\n${cardValueFor}\n${fillCardFrame}\nreturn fillCardFrame(${JSON.stringify(card)}); })()`;
}

/**
 * @param {object} deps
 * @param {(channel: string, payload: object) => void} deps.emit vers la fenêtre du portail
 * @param {(tabId: string) => string} deps.getTabUrl
 * @param {(tabId: string, channel: string, payload: object) => boolean} deps.sendToTab
 * @param {(tabId: string, target: { frameHost: string | null, script: string }) => Promise<{ filled: number, types: string[] }>} deps.fillFrames
 * @param {object} deps.popover popover partagé (password-popover.js), propriétaire `card`
 */
function createCardAutofillController({
  emit,
  getTabUrl,
  sendToTab,
  fillFrames,
  popover,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let enabled = false;
  let cards = [];
  let labels = { ...DEFAULT_LABELS };
  let popoverTab = null;
  let blurTimer = null;
  /** requestId → demande née d'un choix de la personne ; à usage unique, 2 min. */
  const requests = new Map();

  function hidePopover(tabId) {
    if (!popoverTab || (tabId && tabId !== popoverTab)) return;
    const tab = popoverTab;
    popoverTab = null;
    clearTimer(blurTimer);
    blurTimer = null;
    popover.hide();
    sendToTab(tab, 'lasco-cc:popover', { open: false });
  }

  function dropRequestsOf(tabId) {
    for (const [id, request] of requests) if (request.tabId === tabId) requests.delete(id);
  }

  function setCards({ enabled: next, cards: list, labels: texts } = {}) {
    enabled = next === true;
    if (!enabled) {
      hidePopover();
      cards = [];
      requests.clear();
      return { ok: true, enabled: false, count: 0 };
    }
    cards = cleanSuggestions(list);
    labels = cleanLabels(texts);
    if (popoverTab) hidePopover();
    return { ok: true, enabled: true, count: cards.length };
  }

  /** De la page : un champ de carte (ou un cadre de paiement) a pris le focus ou a été cliqué. */
  function onField(tabId, frameUrl, payload) {
    const host = passwordHostOf(frameUrl);
    if (!enabled || !host || cards.length === 0) return;
    if (!payload || !FIELD_TYPES.has(payload.fieldType)) return;
    const rect = payload.rect;
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
    let frameHost = null;
    if (payload.frameHost != null) {
      frameHost = cleanText(payload.frameHost, 253).toLowerCase();
      if (!/^[a-z0-9.-]+$/.test(frameHost)) return;
    }
    clearTimer(blurTimer);
    blurTimer = null;
    const items = popoverRows(cards, labels);
    const model = {
      host,
      items,
      labels: { title: labels.title, manage: labels.manage, empty: '', other: '' },
      actions: [{ icon: 'settings', label: labels.manage, action: 'manage' }],
    };
    popoverTab = tabId;
    popover.show(tabId, rect, model, (choice) => {
      hidePopover(tabId);
      if (!choice) return;
      if (choice.type === 'fill') {
        const card = cards.find((entry) => entry.id === choice.id);
        // La page a pu naviguer entre-temps : seulement le site du popover.
        if (!card || passwordHostOf(getTabUrl(tabId)) !== host) return;
        dropRequestsOf(tabId);
        const requestId = crypto.randomUUID();
        requests.set(requestId, { tabId, host, frameHost, cardId: card.id, at: now() });
        emit('browser-tab-card-fill-request', { tabId, host, ...(frameHost ? { frameHost } : {}), cardId: card.id, requestId });
      } else if (choice.type === 'manage') {
        emit('browser-tab-card-action', { tabId, host, action: 'manage' });
      }
    });
    if (popoverTab === tabId) sendToTab(tabId, 'lasco-cc:popover', { open: true });
  }

  function onFieldLeave(tabId, payload) {
    if (popoverTab !== tabId) return;
    if (!payload || payload.reason !== 'blur') {
      hidePopover(tabId);
      return;
    }
    clearTimer(blurTimer);
    blurTimer = setTimer(() => {
      blurTimer = null;
      if (popoverTab === tabId && !popover.isFocused()) hidePopover(tabId);
    }, BLUR_GRACE_MS);
  }

  function onKey(tabId, payload) {
    const key = payload && payload.key;
    if (popoverTab !== tabId || !POPOVER_KEYS.has(key)) return;
    if (key === 'Escape') hidePopover(tabId);
    else popover.key(key);
  }

  /** Portail : la carte de CETTE demande, une fois. Desktop remplit et oublie. */
  async function fill({ tabId, host, requestId, card } = {}) {
    const request = typeof requestId === 'string' ? requests.get(requestId) : null;
    if (request) requests.delete(requestId);
    if (!request || request.tabId !== tabId || now() - request.at > REQUEST_TTL_MS) return { ok: false, error: 'unknown-request' };
    const currentHost = passwordHostOf(getTabUrl(tabId));
    if (!currentHost) return { ok: false, error: 'unsupported-page' };
    const asked = typeof host === 'string' ? host.toLowerCase().replace(/^www\./, '') : '';
    if (asked !== currentHost || request.host !== currentHost) return { ok: false, error: 'host-mismatch' };
    const value = cleanCardValue(card);
    if (!value) return { ok: false, error: 'invalid-card' };
    let result;
    try {
      result = await fillFrames(tabId, { frameHost: request.frameHost, script: cardFillScript(value) });
    } catch (_) {
      result = { filled: 0, types: [] };
    }
    const filled = result && Number.isInteger(result.filled) ? result.filled : 0;
    const types = result && Array.isArray(result.types) ? result.types.filter((t) => FIELD_TYPES.has(t)) : [];
    return filled > 0 ? { ok: true, filled, types } : { ok: false, error: 'no-card-form', filled: 0 };
  }

  function forgetTab(tabId) {
    hidePopover(tabId);
    dropRequestsOf(tabId);
  }

  return {
    setCards,
    fill,
    isEnabled: () => enabled,
    forgetTab,
    onNavigate: (tabId) => forgetTab(tabId),
    hidePopover: () => hidePopover(),
    popoverTabId: () => popoverTab,
    onMessage(tabId, frameUrl, channel, payload) {
      if (channel === 'lasco-cc:field') onField(tabId, frameUrl, payload);
      else if (channel === 'lasco-cc:field-leave') onFieldLeave(tabId, payload);
      else if (channel === 'lasco-cc:key') onKey(tabId, payload);
    },
  };
}

const CARD_PAGE_CHANNELS = ['lasco-cc:field', 'lasco-cc:field-leave', 'lasco-cc:key'];

module.exports = {
  createCardAutofillController,
  cardFieldTypeOf,
  cardValueFor,
  formatCardExpiry,
  cardFillScript,
  cleanCardValue,
  cleanSuggestions,
  isPaymentFrameHost,
  CARD_PAGE_CHANNELS,
  CARD_AUTOFILL_OWNER: OWNER,
};
