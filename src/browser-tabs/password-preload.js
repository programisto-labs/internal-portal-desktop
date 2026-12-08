'use strict';

/**
 * Password manager runtime of the web tabs (docs/passwords.md).
 *
 * Runs as the preload of every external browser view, in the main frame only, inside
 * Electron's isolated world (contextIsolation + sandbox): the page shares the DOM but can
 * never reach this script or `ipcRenderer`. Nothing is exposed with contextBridge.
 *
 * - Sign-in detection: when a form with a filled password field is submitted (submit event,
 *   click on a button, Enter), the username and password are sent once to the main process,
 *   which keeps them in memory until the portal asks the user whether to save them.
 * - Two-step sign-ins (Google, Microsoft…): the identifier typed on the first page is sent
 *   on its own and paired with the password of the next page by the main process.
 * - Login field focused or clicked: its position goes to the main process, which shows the
 *   autofill popover under it (Desktop's own view, the page never sees it). Arrows, Enter and
 *   Escape typed in the field are forwarded to it while it is open.
 * - Fill: the main process sends a username / password to write into the fields.
 * - Form autofill (end of this file, docs/form-autofill.md): names, addresses, e-mail and phone
 *   fields of forms without a password field. Sandboxed preloads cannot require local files, hence
 *   one file for both.
 */
const { ipcRenderer } = require('electron');

const TEXT_TYPES = new Set(['', 'text', 'email', 'tel']);
const USERNAME_HINT = /user|login|email|mail|identifier|account|compte|identifiant|nom/i;
const CAPTURE_DEDUPE_MS = 3000;
const FIELD_MENU_THROTTLE_MS = 800;
/** A password filled from the Vault is not offered for saving when the form is sent. */
const FILLED_MEMORY_MS = 10 * 60 * 1000;

let lastCapture = { key: '', at: 0 };
/** Last password written by a Vault fill on this page. */
let lastFilled = { password: '', at: 0 };
let lastFieldMenuAt = 0;

function styleVisible(el) {
  const style = window.getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
}

function isVisible(el) {
  if (!el || !el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  return styleVisible(el);
}

/**
 * Password field to fill. A page hidden for a moment (Vault window open over it) may report empty
 * boxes: fall back on the first password field that its styles do not hide.
 */
function passwordFieldToFill() {
  return (
    visiblePasswordInputs(document)[0] ||
    [...document.querySelectorAll('input[type="password" i]')].find((el) => isPasswordInput(el) && styleVisible(el)) ||
    null
  );
}

function inputType(el) {
  return String(el.getAttribute('type') || '').toLowerCase();
}

function isPasswordInput(el) {
  return el instanceof HTMLInputElement && inputType(el) === 'password' && !el.disabled;
}

function isTextInput(el) {
  return el instanceof HTMLInputElement && TEXT_TYPES.has(inputType(el)) && !el.disabled && !el.readOnly;
}

function visiblePasswordInputs(scope) {
  return [...(scope || document).querySelectorAll('input[type="password" i]')].filter(
    (el) => isPasswordInput(el) && isVisible(el),
  );
}

function looksLikeUsername(el) {
  const autocomplete = String(el.getAttribute('autocomplete') || '').toLowerCase();
  if (autocomplete.includes('username') || autocomplete.includes('email')) return true;
  if (inputType(el) === 'email') return true;
  const hint = `${el.name || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''} ${el.placeholder || ''}`;
  return USERNAME_HINT.test(hint);
}

/** Username field of a sign-in form: hinted field, otherwise the last text field before the password. */
function usernameFieldFor(passwordInput) {
  const scope = (passwordInput && passwordInput.form) || document;
  const candidates = [...scope.querySelectorAll('input')].filter((el) => isTextInput(el) && isVisible(el));
  if (candidates.length === 0) return null;
  const hinted = candidates.filter(looksLikeUsername);
  const before = (el) =>
    !passwordInput || Boolean(el.compareDocumentPosition(passwordInput) & Node.DOCUMENT_POSITION_FOLLOWING);
  const pick = (list) => list.filter(before).pop() || null;
  return pick(hinted) || pick(candidates) || hinted[0] || null;
}

/**
 * Hidden username of a password-only step: sites that already know the account (Google, Microsoft…)
 * keep it in a hidden field with `autocomplete="username"`, as browsers recommend.
 */
function hiddenUsernameValue(passwordInput) {
  const scope = (passwordInput && passwordInput.form) || document;
  for (const el of scope.querySelectorAll('input')) {
    if (!(el instanceof HTMLInputElement) || el.disabled || !el.value) continue;
    const autocomplete = String(el.getAttribute('autocomplete') || '').toLowerCase();
    if (autocomplete.split(/\s+/).includes('username') || (inputType(el) === 'email' && !isVisible(el))) {
      const value = el.value.trim();
      if (value && value.length <= 320) return value;
    }
  }
  return '';
}

/** Username-only step (no visible password field yet). */
function lonelyUsernameField(scope) {
  if (visiblePasswordInputs(document).length > 0) return null;
  const candidates = [...(scope || document).querySelectorAll('input')].filter(
    (el) => isTextInput(el) && isVisible(el) && looksLikeUsername(el),
  );
  return candidates.length === 1 ? candidates[0] : null;
}

/** The password of a sign-in or sign-up form. Change-password forms keep the new one. */
function passwordToSave(scope) {
  const filled = visiblePasswordInputs(scope).filter((el) => el.value);
  if (filled.length === 0) return null;
  if (filled.length === 1) return filled[0];
  const last = filled[filled.length - 1];
  const previous = filled[filled.length - 2];
  return last.value === previous.value ? last : filled[0];
}

function scopeOf(target) {
  const el = target instanceof Element ? target : null;
  return (el && (el.closest('form') || (el.form instanceof HTMLFormElement ? el.form : null))) || document;
}

function captureFrom(target) {
  const scope = scopeOf(target);
  const passwordInput = passwordToSave(scope) || (scope !== document ? passwordToSave(document) : null);
  if (!passwordInput) {
    const usernameInput = lonelyUsernameField(scope);
    const username = usernameInput ? usernameInput.value.trim() : '';
    if (username) ipcRenderer.send('lasco-pw:username', { username });
    return;
  }
  const usernameInput = usernameFieldFor(passwordInput);
  const username = (usernameInput ? usernameInput.value.trim() : '') || hiddenUsernameValue(passwordInput);
  const password = passwordInput.value;
  if (!password || password.length > 1024 || username.length > 320) return;
  // Sign-in made with a password Lasco filled from the Vault: it is already saved.
  if (password === lastFilled.password && Date.now() - lastFilled.at < FILLED_MEMORY_MS) return;
  const key = `${username}\u0000${password}`;
  const now = Date.now();
  if (lastCapture.key === key && now - lastCapture.at < CAPTURE_DEDUPE_MS) return;
  lastCapture = { key, at: now };
  ipcRenderer.send('lasco-pw:capture', { username, password });
}

function isSubmitControl(el) {
  if (!(el instanceof Element)) return false;
  const control = el.closest('button, input[type="submit" i], input[type="image" i], [role="button"]');
  if (!control) return false;
  if (control instanceof HTMLButtonElement) return (control.getAttribute('type') || 'submit').toLowerCase() === 'submit' || !control.form;
  return true;
}

document.addEventListener(
  'submit',
  (event) => {
    if (event.isTrusted) captureFrom(event.target);
  },
  true,
);

document.addEventListener(
  'click',
  (event) => {
    if (!event.isTrusted || !isSubmitControl(event.target)) return;
    captureFrom(event.target);
  },
  true,
);

document.addEventListener(
  'keydown',
  (event) => {
    if (!event.isTrusted || event.key !== 'Enter') return;
    // Enter that picks a row of the popover is not a sign-in.
    if (popoverOpen && popoverHighlighted && event.target === popoverField) return;
    const target = event.target;
    if (isPasswordInput(target) || isTextInput(target)) captureFrom(target);
  },
  true,
);

/** 'username' | 'password' when the element is a login field of the page, else null. */
function loginFieldKind(target) {
  if (isPasswordInput(target)) return 'password';
  if (!isTextInput(target)) return null;
  const password = visiblePasswordInputs(scopeOf(target))[0] || visiblePasswordInputs(document)[0];
  if (password ? usernameFieldFor(password) === target : lonelyUsernameField(document) === target) return 'username';
  return null;
}

function reportField(target, trigger) {
  if (filling) return;
  // An address form (no password field) belongs to the form autofill below.
  if (reportAddressField(target, trigger)) return;
  const kind = loginFieldKind(target);
  if (!kind) return;
  const now = Date.now();
  if (now - lastFieldMenuAt < FIELD_MENU_THROTTLE_MS && popoverField === target) return;
  lastFieldMenuAt = now;
  popoverField = target;
  const rect = target.getBoundingClientRect();
  ipcRenderer.send('lasco-pw:field', {
    kind,
    trigger,
    rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
  });
}

function leaveField(reason) {
  if (!popoverOpen && reason !== 'blur') return;
  ipcRenderer.send('lasco-pw:field-leave', { reason });
}

/** A fill moves the focus from field to field: no popover meanwhile. */
let filling = false;
/** Login field of the page that last asked for the popover. */
let popoverField = null;
/** The main process says whether the popover is shown under that field. */
let popoverOpen = false;
/** An arrow moved the highlight: Enter then belongs to the popover, not to the form. */
let popoverHighlighted = false;

ipcRenderer.on('lasco-pw:popover', (_event, state) => {
  popoverOpen = Boolean(state && state.open === true);
  popoverHighlighted = false;
});

// Focus (Tab, autofocus, click): the popover opens under the field when the Vault has credentials
// for the site, like Chrome. A click also opens it without any credential (another Vault one).
document.addEventListener(
  'focusin',
  (event) => {
    if (event.isTrusted) reportField(event.target, 'focus');
  },
  true,
);

document.addEventListener(
  'pointerdown',
  (event) => {
    if (!event.isTrusted || event.button !== 0) return;
    if (event.target === popoverField && popoverOpen) return;
    reportField(event.target, 'click');
  },
  true,
);

document.addEventListener(
  'focusout',
  (event) => {
    if (event.isTrusted && event.target === popoverField) leaveField('blur');
  },
  true,
);

document.addEventListener(
  'input',
  (event) => {
    if (event.isTrusted && event.target === popoverField) leaveField('input');
  },
  true,
);

window.addEventListener(
  'scroll',
  () => leaveField('scroll'),
  { capture: true, passive: true },
);

window.addEventListener('resize', () => leaveField('scroll'), { passive: true });

// ↑ ↓ Enter Escape go to the popover while it is open; the field keeps the focus.
document.addEventListener(
  'keydown',
  (event) => {
    if (!event.isTrusted || !popoverOpen || event.target !== popoverField) return;
    const key = event.key;
    if (key === 'Tab') {
      leaveField('tab');
      return;
    }
    if (key === 'Enter' && !popoverHighlighted) return;
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Enter' && key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === 'ArrowDown' || key === 'ArrowUp') popoverHighlighted = true;
    ipcRenderer.send('lasco-pw:key', { key });
  },
  true,
);

/** Writes a value the way a person typing would be seen by the page's framework. */
function setFieldValue(el, value) {
  el.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function submitFrom(el) {
  const form = el.form || el.closest('form');
  if (form) {
    const button = form.querySelector('button[type="submit" i], input[type="submit" i], button:not([type])');
    if (button && isVisible(button) && !button.disabled) {
      button.click();
      return true;
    }
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
      return true;
    }
  }
  return false;
}

ipcRenderer.on('lasco-pw:fill', (_event, payload) => {
  const requestId = payload && payload.requestId;
  const result = { requestId, username: false, password: false, submitted: false };
  filling = true;
  try {
    const username = typeof payload.username === 'string' ? payload.username : '';
    const password = typeof payload.password === 'string' ? payload.password : '';
    const passwordInput = passwordFieldToFill();
    const usernameInput = passwordInput ? usernameFieldFor(passwordInput) : lonelyUsernameField(document);
    if (usernameInput && username) {
      setFieldValue(usernameInput, username);
      result.username = true;
    }
    if (passwordInput && password) {
      setFieldValue(passwordInput, password);
      result.password = true;
    }
    if (payload.submit === true && (result.password || result.username)) {
      result.submitted = submitFrom(passwordInput || usernameInput);
    }
    // Saving what was just filled from the Vault would only re-offer the same login.
    if (result.password) lastFilled = { password, at: Date.now() };
  } catch (_) {
    // Leave the page as it is; the main process reports "no login form".
  } finally {
    filling = false;
  }
  ipcRenderer.send('lasco-pw:fill-result', result);
});

/* ------------------------------------------------------------------------------------------------
 * Form autofill (docs/form-autofill.md): names, addresses, e-mail, phone, like Chrome's
 * « Addresses and more ». Same isolation as the password manager above: this world only, trusted
 * events only, the popover is Desktop's own view. Never a password, a card or a one-time code.
 * ---------------------------------------------------------------------------------------------- */

/** `autocomplete` tokens (WHATWG) → field type. `section-*`, `shipping`, `billing`, `home`… are skipped. */
const AUTOCOMPLETE_TYPES = {
  name: 'fullName',
  'given-name': 'givenName',
  'family-name': 'familyName',
  organization: 'organization',
  'street-address': 'streetAddress',
  'address-line1': 'addressLine1',
  'address-line2': 'addressLine2',
  'postal-code': 'postalCode',
  'address-level2': 'city',
  'address-level1': 'region',
  country: 'country',
  'country-name': 'country',
  email: 'email',
  tel: 'phone',
  'tel-national': 'phone',
};
/** Tokens that mean « not an address field », whatever the name says. */
const AUTOCOMPLETE_NEVER = /^(cc-|current-password|new-password|one-time-code|username|webauthn|bday|sex|url|photo|transaction-|language|impp|nickname|honorific)/;

/** Hints read in name, id, placeholder, aria-label and label text, in the languages Lasco ships. */
const NEVER_HINT = /search|recherche|suche|buscar|cerca|captcha|coupon|promo|voucher|gift|card.?num|carte|cvc|cvv|iban|bic\b|swift|password|mot.?de.?passe|passwort|contrase|otp|verification|code.?sms|siret|siren|tva|vat|birth|naissance|date/i;
const FIELD_HINTS = [
  ['email', /e-?mail|courriel|correo/i],
  ['phone', /phone|t[ée]l[ée]phone|\btel\b|\btél\b|mobile|portable|cellulaire|\bgsm\b|telefon|tel[eé]fono|cellulare/i],
  ['addressLine2', /address.?(line)?.?2|adresse.?2|addr.?2|line.?2|compl[ée]ment|appartement|apartment|\bapt\b|\bsuite\b|b[aâ]timent|building|etage|étage|zusatz/i],
  ['postalCode', /zip|postal|post.?code|code.?postal|\bcp\b|\bplz\b|\bcap\b|c[oó]digo.?postal/i],
  ['city', /city|town|ville|localit|commune|\bstadt\b|\bort\b|ciudad|citt[aà]|comune|municipio/i],
  ['country', /country|\bpays\b|\bland\b|pa[ií]s|paese|nazione/i],
  ['region', /\bstate\b|province|r[ée]gion|d[ée]partement|county|bundesland|provincia|estado/i],
  ['organization', /company|organi[sz]ation|soci[ée]t[ée]|entreprise|employer|employeur|firma|unternehmen|empresa|azienda|raison.?sociale/i],
  ['givenName', /first.?name|given.?name|\bfname\b|forename|pr[ée]nom|vorname|nombre(?!.*apellido)|nome(?!.*cognome)/i],
  ['familyName', /last.?name|family.?name|surname|\blname\b|nom.?de.?famille|nachname|apellido|cognome|\bnom\b/i],
  ['fullName', /full.?name|your.?name|nom.?complet|\bname\b|\bnom\b/i],
  ['addressLine1', /address|adresse|street|\brue\b|stra(ss|ß)e|direcci[oó]n|indirizzo|line.?1|\baddr\b|voie/i],
];
const ADDRESS_INPUT_TYPES = new Set(['', 'text', 'email', 'tel']);
const AF_FIELD_THROTTLE_MS = 800;
/** Values filled from a profile on this page: the form sent with them is already saved. */
const AF_FILLED_MEMORY_MS = 10 * 60 * 1000;

let afFilling = false;
let afField = null;
let afOpen = false;
let afHighlighted = false;
let afLastFieldAt = 0;
let afLastFilled = { key: '', at: 0 };

function labelTextOf(el) {
  const parts = [];
  if (el.labels) for (const label of el.labels) parts.push(label.textContent || '');
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    for (const id of labelledBy.split(/\s+/)) {
      const node = id ? document.getElementById(id) : null;
      if (node) parts.push(node.textContent || '');
    }
  }
  return parts.join(' ').slice(0, 200);
}

function isAddressCandidate(el) {
  if (el instanceof HTMLInputElement) {
    return ADDRESS_INPUT_TYPES.has(inputType(el)) && !el.disabled && !el.readOnly;
  }
  if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly;
  if (el instanceof HTMLSelectElement) return !el.disabled;
  return false;
}

/** Field type of an element, or null. `autocomplete` first, then the hints, like browsers do. */
function addressFieldType(el) {
  if (!isAddressCandidate(el)) return null;
  const tokens = String(el.getAttribute('autocomplete') || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const last = tokens[tokens.length - 1] || '';
  if (last && AUTOCOMPLETE_NEVER.test(last)) return null;
  if (last && AUTOCOMPLETE_TYPES[last]) {
    const type = AUTOCOMPLETE_TYPES[last];
    return el instanceof HTMLSelectElement && type !== 'country' && type !== 'region' ? null : type;
  }
  if (el instanceof HTMLInputElement && inputType(el) === 'email') return 'email';
  if (el instanceof HTMLInputElement && inputType(el) === 'tel') return 'phone';
  const hint = `${el.name || ''} ${el.id || ''} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''} ${labelTextOf(el)}`;
  if (!hint.trim() || NEVER_HINT.test(hint)) return null;
  for (const [type, pattern] of FIELD_HINTS) {
    if (!pattern.test(hint)) continue;
    if (el instanceof HTMLSelectElement) return type === 'country' || type === 'region' ? type : null;
    if (el instanceof HTMLTextAreaElement) return type === 'addressLine1' ? 'streetAddress' : null;
    return type;
  }
  return null;
}

/**
 * Address fields of a form (or of the page outside any form): visible, typed. « Nom » alone (no first
 * name field) is the full name. A form with a password field belongs to the password manager.
 */
function addressFieldsOf(scope) {
  if (visiblePasswordInputs(scope).length > 0) return [];
  const fields = [];
  for (const el of scope.querySelectorAll('input, textarea, select')) {
    if (scope === document && el.form) continue;
    if (!isVisible(el)) continue;
    const type = addressFieldType(el);
    if (type) fields.push({ el, type });
  }
  const types = new Set(fields.map((field) => field.type));
  if (!types.has('givenName')) {
    for (const field of fields) if (field.type === 'familyName' && /\bnom\b/i.test(`${field.el.name} ${field.el.id} ${labelTextOf(field.el)}`) && !/famille/i.test(labelTextOf(field.el))) field.type = 'fullName';
  }
  return fields;
}

/** An address form: two kinds of address fields at least, or a field the site marked with `autocomplete`. */
function addressFormFor(target) {
  const scope = scopeOf(target);
  const fields = addressFieldsOf(scope);
  const field = fields.find((entry) => entry.el === target);
  if (!field) return null;
  const kinds = new Set(fields.map((entry) => entry.type));
  const declared = Boolean(AUTOCOMPLETE_TYPES[String(target.getAttribute('autocomplete') || '').toLowerCase().trim().split(/\s+/).pop()]);
  if (kinds.size < 2 && !declared) return null;
  return { scope, fields, field };
}

/** Focus or click on an address field: the main process shows the profiles under it. True when handled. */
function reportAddressField(target, trigger) {
  if (afFilling || filling) return false;
  const form = addressFormFor(target);
  if (!form) return false;
  if (trigger === 'click' && afOpen && afField === target) return true;
  const at = Date.now();
  if (at - afLastFieldAt < AF_FIELD_THROTTLE_MS && afField === target) return true;
  afLastFieldAt = at;
  afField = target;
  const rect = target.getBoundingClientRect();
  ipcRenderer.send('lasco-af:field', {
    fieldType: form.field.type,
    trigger,
    rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
  });
  return true;
}

function afLeave(reason) {
  if (!afOpen && reason !== 'blur') return;
  ipcRenderer.send('lasco-af:field-leave', { reason });
}

ipcRenderer.on('lasco-af:popover', (_event, state) => {
  afOpen = Boolean(state && state.open === true);
  afHighlighted = false;
});

function valueForType(fields, type) {
  if (type === 'fullName') return [fields.givenName, fields.familyName].filter(Boolean).join(' ');
  if (type === 'streetAddress') return [fields.addressLine1, fields.addressLine2].filter(Boolean).join('\n');
  return fields[type] || '';
}

function plain(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/** Option of a country / region list matching the value (text or value, accents ignored). */
function selectOption(select, value) {
  const wanted = plain(value);
  if (!wanted) return null;
  const options = [...select.options];
  return (
    options.find((option) => plain(option.value) === wanted || plain(option.textContent) === wanted) ||
    options.find((option) => wanted.length >= 3 && plain(option.textContent).startsWith(wanted)) ||
    null
  );
}

function setAnyValue(el, value) {
  if (el instanceof HTMLSelectElement) {
    const option = selectOption(el, value);
    if (!option) return false;
    el.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, option.value);
  } else {
    el.focus();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

function fieldsKey(fields) {
  return Object.keys(fields)
    .sort()
    .map((key) => `${key}=${plain(fields[key])}`)
    .join('|');
}

/**
 * Fill the form of the field that opened the popover: that field, and every empty address field of the
 * same form (like Chrome, a value the person already typed elsewhere is kept).
 */
ipcRenderer.on('lasco-af:fill', (_event, payload) => {
  const requestId = payload && payload.requestId;
  const fields = payload && payload.fields && typeof payload.fields === 'object' ? payload.fields : {};
  let filled = 0;
  const types = [];
  // An agent (no popover): the form the person is in, else the page's largest address form.
  const origin = payload && payload.agent === true ? null : afField;
  afFilling = true;
  try {
    const form = origin ? (origin.isConnected ? addressFormFor(origin) : null) : formForAgent();
    if (form) {
      for (const { el, type } of form.fields) {
        const value = valueForType(fields, type);
        if (!value) continue;
        if (el !== origin && el.value && !(el instanceof HTMLSelectElement)) continue;
        if (setAnyValue(el, value)) {
          filled += 1;
          if (!types.includes(type)) types.push(type);
          // Agent fill: the page snapshot shows « filled », never the value (agent-dom.js).
          if (!origin) el.setAttribute('data-lasco-autofill', '');
        }
      }
      if (origin && origin.isConnected) origin.focus();
      else if (document.activeElement instanceof HTMLElement && types.length > 0) document.activeElement.blur();
      afLastFilled = { key: fieldsKey(readAddressForm(form.fields)), at: Date.now() };
    }
  } catch (_) {
    // Leave the page as it is.
  } finally {
    afFilling = false;
  }
  ipcRenderer.send('lasco-af:fill-result', { requestId, filled, types });
});

/** Address form an agent fills: where the focus is, else the one with the most kinds of address fields. */
function formForAgent() {
  const active = document.activeElement;
  if (active && active !== document.body) {
    const form = addressFormFor(active);
    if (form) return form;
  }
  let best = null;
  for (const scope of [...document.forms, document]) {
    const fields = addressFieldsOf(scope);
    const kinds = new Set(fields.map((field) => field.type)).size;
    if (kinds >= 2 && (!best || kinds > best.kinds)) best = { scope, fields, kinds };
  }
  return best ? { scope: best.scope, fields: best.fields, field: null } : null;
}

/** Values typed in an address form, as profile fields (« Nom complet » split, street on two lines). */
function readAddressForm(fields) {
  const out = {};
  for (const { el, type } of fields) {
    let value = el instanceof HTMLSelectElement ? (el.selectedOptions[0] ? el.selectedOptions[0].textContent : '') : el.value;
    value = String(value || '').trim();
    if (!value || value.length > 320) continue;
    if (el instanceof HTMLSelectElement && el.selectedIndex <= 0 && !el.value) continue;
    if (type === 'fullName') {
      const parts = value.split(/\s+/);
      if (!out.givenName) out.givenName = parts.shift();
      if (parts.length && !out.familyName) out.familyName = parts.join(' ');
    } else if (type === 'streetAddress') {
      const lines = value.split(/\n+/).map((line) => line.trim()).filter(Boolean);
      if (lines[0] && !out.addressLine1) out.addressLine1 = lines[0];
      if (lines.length > 1 && !out.addressLine2) out.addressLine2 = lines.slice(1).join(', ');
    } else if (!out[type]) {
      out[type] = value.replace(/\s+/g, ' ');
    }
  }
  return out;
}

/** An address form was sent: its values go to the main process, which asks the portal to offer saving them. */
function captureAddressFrom(target) {
  const scope = scopeOf(target);
  const fields = addressFieldsOf(scope);
  if (new Set(fields.map((field) => field.type)).size < 3) return;
  const values = readAddressForm(fields);
  if (Object.keys(values).length < 3) return;
  if (fieldsKey(values) === afLastFilled.key && Date.now() - afLastFilled.at < AF_FILLED_MEMORY_MS) return;
  ipcRenderer.send('lasco-af:capture', { fields: values });
}

document.addEventListener(
  'submit',
  (event) => {
    if (event.isTrusted) captureAddressFrom(event.target);
  },
  true,
);

document.addEventListener(
  'click',
  (event) => {
    if (event.isTrusted && isSubmitControl(event.target)) captureAddressFrom(event.target);
  },
  true,
);

document.addEventListener(
  'focusout',
  (event) => {
    if (event.isTrusted && event.target === afField) afLeave('blur');
  },
  true,
);

document.addEventListener(
  'input',
  (event) => {
    if (!event.isTrusted) return;
    // Typed by the person (or by the agent, as keystrokes): the value is no longer the saved one.
    if (event.target instanceof Element) event.target.removeAttribute('data-lasco-autofill');
    if (event.target === afField) afLeave('input');
  },
  true,
);

window.addEventListener('scroll', () => afLeave('scroll'), { capture: true, passive: true });
window.addEventListener('resize', () => afLeave('scroll'), { passive: true });

// ↑ ↓ Enter Escape go to the popover while it is open; the field keeps the focus. Enter without a
// highlighted row sends the form as usual (and may offer to save it).
document.addEventListener(
  'keydown',
  (event) => {
    if (!event.isTrusted) return;
    if (afOpen && event.target === afField) {
      const key = event.key;
      if (key === 'Tab') {
        afLeave('tab');
        return;
      }
      if (key === 'Enter' && afHighlighted) {
        event.preventDefault();
        event.stopImmediatePropagation();
        ipcRenderer.send('lasco-af:key', { key });
        return;
      }
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (key !== 'Escape') afHighlighted = true;
        ipcRenderer.send('lasco-af:key', { key });
        return;
      }
    }
    if (event.key === 'Enter' && isAddressCandidate(event.target) && !(event.target instanceof HTMLTextAreaElement)) {
      captureAddressFrom(event.target);
    }
  },
  true,
);

// --- Mise en veille des onglets (docs/tab-sleep.md) ---
// Champs que la personne a modifiés (événements de confiance seulement : un script de la page qui
// coche une case ne compte pas). Lu par le relevé d'avant veille, exécuté dans ce même monde isolé
// (999) : une saisie en cours garde l'onglet éveillé. Rien n'est exposé à la page.
const sleepEditedFields = new Set();
globalThis.__lascoSleepEditedFields = sleepEditedFields;
window.addEventListener(
  'input',
  (event) => {
    const target = event.target;
    if (!event.isTrusted || !target || target.nodeType !== 1) return;
    if (target.matches('input, textarea, select') || target.isContentEditable) sleepEditedFields.add(target);
  },
  true,
);
// Formulaire envoyé ou remis à zéro : sa saisie n'est plus en cours.
const forgetSleepEditedFields = (event) => {
  const form = event.target;
  if (!form || typeof form.contains !== 'function') return;
  for (const field of [...sleepEditedFields]) if (form.contains(field)) sleepEditedFields.delete(field);
};
window.addEventListener('submit', forgetSleepEditedFields, true);
window.addEventListener('reset', forgetSleepEditedFields, true);

/* ------------------------------------------------------------------------------------------------
 * Codes à usage unique (docs/passwords.md, « One-time codes ») : le portail a calculé le code TOTP de
 * l'identifiant qu'il vient de remplir ; Desktop le saisit dans le champ de code de la page. Jamais un
 * champ qu'on ne reconnaît pas : `autocomplete="one-time-code"`, un champ de code unique, ou une rangée
 * de cases d'un chiffre.
 * ---------------------------------------------------------------------------------------------- */

const OTP_HINT = /otp|one.?time|2fa|mfa|totp|verif|code|token|\bpin\b|authenticat|security.?code/i;
const OTP_TYPES = new Set(['', 'text', 'tel', 'number']);

function isOtpInput(el) {
  return el instanceof HTMLInputElement && OTP_TYPES.has(inputType(el)) && !el.disabled && !el.readOnly && isVisible(el);
}

/** Champ(s) de code de la page : `{ single }` ou `{ boxes }` (une case par chiffre), sinon null. */
function oneTimeCodeTarget(length) {
  const inputs = [...document.querySelectorAll('input')].filter(isOtpInput);
  const tagged = inputs.filter((el) => String(el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).includes('one-time-code'));
  if (tagged.length === 1 && Number(tagged[0].maxLength) !== 1) return { single: tagged[0] };
  const boxes = inputs.filter((el) => Number(el.maxLength) === 1);
  if (boxes.length === length) return { boxes };
  const hinted = inputs.filter((el) => {
    const max = Number(el.maxLength);
    const hint = `${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''} ${labelTextOf(el)}`;
    return OTP_HINT.test(hint) && (max <= 0 || (max >= length && max <= 10));
  });
  return hinted.length === 1 ? { single: hinted[0] } : null;
}

ipcRenderer.on('lasco-pw:fill-otp', (_event, payload) => {
  const requestId = payload && payload.requestId;
  const code = payload && typeof payload.code === 'string' && /^\d{4,10}$/.test(payload.code) ? payload.code : '';
  const result = { requestId, code: false, submitted: false };
  filling = true;
  try {
    const target = code ? oneTimeCodeTarget(code.length) : null;
    if (target && target.single) {
      setFieldValue(target.single, code);
      result.code = true;
      if (payload.submit === true) result.submitted = submitFrom(target.single);
    } else if (target && target.boxes) {
      target.boxes.forEach((el, i) => setFieldValue(el, code[i]));
      result.code = true;
      if (payload.submit === true) result.submitted = submitFrom(target.boxes[target.boxes.length - 1]);
    }
  } catch (_) {
    // Page laissée telle quelle : « pas de champ de code ».
  } finally {
    filling = false;
  }
  ipcRenderer.send('lasco-pw:fill-otp-result', result);
});

/* ------------------------------------------------------------------------------------------------
 * Cartes bancaires (docs/form-autofill.md, « Payment cards ») : un champ de carte de la page, ou un cadre
 * de paiement d'un autre site (Stripe, Adyen…) qui prend le focus, ouvre le popover de Desktop. Le
 * remplissage est fait par le processus principal dans chaque cadre concerné : la carte ne passe pas par
 * ce monde isolé. Événements de confiance seulement.
 * ---------------------------------------------------------------------------------------------- */

// card-field:start
/** Type de champ de carte d'après ses attributs (`autocomplete` d'abord, puis nom, id, libellés). Copie de card-autofill.js (vérifiée par scripts/test-card-autofill.js). */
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

const CC_FIELD_THROTTLE_MS = 800;
const CC_PAYMENT_FRAME_HOST = /(^|\.)(stripe\.com|stripe\.network|adyen\.com|braintreegateway\.com|braintree-api\.com|checkout\.com|mollie\.com|payplug\.com|payzen\.eu|lyra\.com|worldpay\.com|squareup\.com|recurly\.com|chargebee\.com|paddle\.com|paypal\.com|hipay\.com|stancer\.com|monei\.com|gocardless\.com)$/;
const CC_FRAME_HINT = /card|carte|paiement|payment|cvc|cvv|kreditkarte|tarjeta|carta/i;
let ccField = null;
let ccOpen = false;
let ccHighlighted = false;
let ccLastFieldAt = 0;

function ccAttrsOf(el) {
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
  };
}

function ccReport(target, fieldType, frameHost) {
  const at = Date.now();
  if (at - ccLastFieldAt < CC_FIELD_THROTTLE_MS && ccField === target) return;
  ccLastFieldAt = at;
  ccField = target;
  const rect = target.getBoundingClientRect();
  ipcRenderer.send('lasco-cc:field', {
    fieldType,
    rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
    ...(frameHost ? { frameHost } : {}),
  });
}

function ccFieldOf(target) {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return null;
  if (target.disabled || target.readOnly) return null;
  return cardFieldTypeOf(ccAttrsOf(target));
}

function ccOnField(target) {
  if (filling) return;
  const type = ccFieldOf(target);
  if (type) ccReport(target, type, null);
}

function ccLeave(reason) {
  if (!ccOpen && reason !== 'blur') return;
  ipcRenderer.send('lasco-cc:field-leave', { reason });
}

ipcRenderer.on('lasco-cc:popover', (_event, state) => {
  ccOpen = Boolean(state && state.open === true);
  ccHighlighted = false;
});

document.addEventListener(
  'focusin',
  (event) => {
    if (event.isTrusted) ccOnField(event.target);
  },
  true,
);
document.addEventListener(
  'pointerdown',
  (event) => {
    if (!event.isTrusted || event.button !== 0) return;
    if (ccOpen && event.target === ccField) return;
    ccOnField(event.target);
  },
  true,
);
document.addEventListener(
  'focusout',
  (event) => {
    if (event.isTrusted && event.target === ccField) ccLeave('blur');
  },
  true,
);
document.addEventListener(
  'input',
  (event) => {
    if (event.isTrusted && event.target === ccField) ccLeave('input');
  },
  true,
);
window.addEventListener('scroll', () => ccLeave('scroll'), { capture: true, passive: true });
document.addEventListener(
  'keydown',
  (event) => {
    if (!event.isTrusted || !ccOpen || event.target !== ccField) return;
    const key = event.key;
    if (key === 'Tab') {
      ccLeave('tab');
      return;
    }
    if (key === 'Enter' && !ccHighlighted) return;
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Escape' || key === 'Enter') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (key === 'ArrowDown' || key === 'ArrowUp') ccHighlighted = true;
      ipcRenderer.send('lasco-cc:key', { key });
    }
  },
  true,
);

// Le focus passe dans un cadre de paiement d'un autre site : la page perd le focus et l'élément actif
// devient l'iframe. Le popover s'ouvre sous le cadre ; le processus principal remplit ce cadre.
window.addEventListener('blur', (event) => {
  if (!event.isTrusted || filling) return;
  setTimeout(() => {
    const frame = document.activeElement;
    if (!(frame instanceof HTMLIFrameElement)) return;
    let host = '';
    try {
      const url = new URL(frame.src, location.href);
      if (url.protocol !== 'https:') return;
      host = url.hostname.toLowerCase();
    } catch (_) {
      return;
    }
    if (host === location.hostname.toLowerCase()) return;
    const hint = `${frame.title || ''} ${frame.name || ''} ${frame.getAttribute('aria-label') || ''}`;
    if (!CC_PAYMENT_FRAME_HOST.test(host) && !CC_FRAME_HINT.test(hint)) return;
    ccReport(frame, 'number', host);
  }, 0);
});
window.addEventListener('focus', (event) => {
  if (event.isTrusted && ccField instanceof HTMLIFrameElement) ccLeave('blur');
});

/* ------------------------------------------------------------------------------------------------
 * Passkeys (docs/passkeys-provider.md) : Lasco Desktop sert les passkeys du Coffre aux sites, comme un
 * gestionnaire de mots de passe. `navigator.credentials.create` / `.get` (option `publicKey`) sont
 * enveloppés dans le monde de la page par un script court ; les options partent, en JSON, au processus
 * principal, qui contrôle l'origine (lue sur le cadre, jamais dans la demande), le rpId et fabrique
 * `clientDataJSON`. Le portail demande à la personne et signe. Sans réponse de Lasco (Coffre absent,
 * « Utiliser un autre appareil »), la page retrouve le WebAuthn de Chromium.
 * Le script de la page ne reçoit que deux fonctions (demander, annuler) : ni `ipcRenderer`, ni rien
 * d'autre d'Electron.
 * ---------------------------------------------------------------------------------------------- */

// passkey-shim:start
/** Exécuté dans le monde principal de la page (`contextBridge.executeInMainWorld`) : aucune variable extérieure. */
function installPasskeyShim(requestPasskey, abortPasskey) {
  const creds = navigator.credentials;
  if (!creds || typeof creds.create !== 'function' || typeof creds.get !== 'function') return;
  const nativeCreate = creds.create.bind(creds);
  const nativeGet = creds.get.bind(creds);
  const toBytes = (source) => {
    if (source instanceof ArrayBuffer) return new Uint8Array(source);
    if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    return null;
  };
  const b64 = (source) => {
    const bytes = toBytes(source);
    if (!bytes) return undefined;
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const buffer = (value) => {
    const s = String(value || '');
    const binary = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out.buffer;
  };
  const descriptors = (list) =>
    Array.isArray(list) ? list.slice(0, 64).map((d) => ({ type: d && d.type, id: b64(d && d.id) })) : undefined;
  const serialize = (kind, pk) => {
    if (kind === 'create') {
      return {
        rp: pk.rp ? { id: pk.rp.id, name: pk.rp.name } : {},
        user: pk.user ? { id: b64(pk.user.id), name: pk.user.name, displayName: pk.user.displayName } : null,
        challenge: b64(pk.challenge),
        pubKeyCredParams: Array.isArray(pk.pubKeyCredParams)
          ? pk.pubKeyCredParams.map((p) => ({ type: p && p.type, alg: p && p.alg }))
          : [],
        timeout: pk.timeout,
        excludeCredentials: descriptors(pk.excludeCredentials),
        authenticatorSelection: pk.authenticatorSelection
          ? { residentKey: pk.authenticatorSelection.residentKey, userVerification: pk.authenticatorSelection.userVerification }
          : undefined,
        extensions: pk.extensions ? { credProps: pk.extensions.credProps === true } : undefined,
      };
    }
    return {
      rpId: pk.rpId,
      challenge: b64(pk.challenge),
      timeout: pk.timeout,
      allowCredentials: descriptors(pk.allowCredentials),
      userVerification: pk.userVerification,
    };
  };
  const define = (target, props) => {
    for (const key of Object.keys(props)) {
      Object.defineProperty(target, key, { value: props[key], enumerable: true, configurable: true });
    }
    return target;
  };
  const proto = (name) => (typeof window[name] === 'function' && window[name].prototype) || Object.prototype;
  const credentialOf = (kind, c) => {
    const r = c.response;
    const response = Object.create(proto(kind === 'create' ? 'AuthenticatorAttestationResponse' : 'AuthenticatorAssertionResponse'));
    if (kind === 'create') {
      define(response, {
        clientDataJSON: buffer(r.clientDataJSON),
        attestationObject: buffer(r.attestationObject),
        getAuthenticatorData: () => buffer(r.authenticatorData),
        getPublicKey: () => buffer(r.publicKey),
        getPublicKeyAlgorithm: () => r.publicKeyAlgorithm,
        getTransports: () => r.transports.slice(),
      });
    } else {
      define(response, {
        clientDataJSON: buffer(r.clientDataJSON),
        authenticatorData: buffer(r.authenticatorData),
        signature: buffer(r.signature),
        userHandle: r.userHandle ? buffer(r.userHandle) : null,
      });
    }
    const extensions = c.clientExtensionResults || {};
    return define(Object.create(proto('PublicKeyCredential')), {
      id: c.id,
      rawId: buffer(c.rawId),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response,
      getClientExtensionResults: () => JSON.parse(JSON.stringify(extensions)),
      toJSON: () => ({
        id: c.id,
        rawId: c.rawId,
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: JSON.parse(JSON.stringify(extensions)),
        response: JSON.parse(JSON.stringify(r)),
      }),
    });
  };
  const errorOf = (code) => {
    if (code === 'invalid-state') return new DOMException('The authenticator already holds a credential for this account.', 'InvalidStateError');
    if (code === 'security') return new DOMException('The relying party ID is not a registrable domain suffix of the origin.', 'SecurityError');
    return new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError');
  };
  let seq = 0;
  const handle = async (kind, options, native) => {
    const pk = options && options.publicKey;
    // Hors `publicKey`, cadre imbriqué, ou remplissage automatique (`mediation: 'conditional'`) : Chromium.
    if (!pk || window !== window.top || options.mediation === 'conditional') return native(options);
    const signal = options.signal;
    if (signal && signal.aborted) throw signal.reason || new DOMException('The operation was aborted.', 'AbortError');
    seq += 1;
    const id = `pk${Date.now().toString(36)}${seq}`;
    let payload;
    try {
      payload = { kind, id, publicKey: serialize(kind, pk) };
    } catch (_) {
      return native(options);
    }
    let onAbort = null;
    const aborted = signal
      ? new Promise((_resolve, reject) => {
          onAbort = () => {
            abortPasskey(id);
            reject(signal.reason || new DOMException('The operation was aborted.', 'AbortError'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
        })
      : null;
    let answer;
    try {
      const raw = await (aborted ? Promise.race([requestPasskey(payload), aborted]) : requestPasskey(payload));
      answer = JSON.parse(raw);
    } finally {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
    if (answer && answer.ok === true && answer.credential) return credentialOf(kind, answer.credential);
    if (!answer || answer.error === 'fallback') return native(options);
    throw errorOf(answer.error);
  };
  creds.create = function create(options) {
    return handle('create', options, nativeCreate);
  };
  creds.get = function get(options) {
    return handle('get', options, nativeGet);
  };
  const PKC = window.PublicKeyCredential;
  if (PKC && typeof PKC.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
    const nativeAvailable = PKC.isUserVerifyingPlatformAuthenticatorAvailable.bind(PKC);
    PKC.isUserVerifyingPlatformAuthenticatorAvailable = async function isUserVerifyingPlatformAuthenticatorAvailable() {
      try {
        const answer = JSON.parse(await requestPasskey({ kind: 'probe' }));
        if (answer && answer.ok === true) return true;
      } catch (_) {
        // Repli : réponse de Chromium.
      }
      return nativeAvailable();
    };
  }
}
// passkey-shim:end

try {
  const { contextBridge } = require('electron');
  if (contextBridge && typeof contextBridge.executeInMainWorld === 'function' && window === window.top) {
    contextBridge.executeInMainWorld({
      func: installPasskeyShim,
      args: [
        (payload) => ipcRenderer.invoke('lasco-pk:request', payload),
        (id) => ipcRenderer.send('lasco-pk:abort', { id: String(id || '').slice(0, 64) }),
      ],
    });
  }
} catch (_) {
  // Ancien Electron : la page garde le WebAuthn de Chromium.
}

/* ------------------------------------------------------------------------------------------------
 * Mode apprentissage du portail (docs/demonstration.md). Pendant un enregistrement demandé par le
 * portail, les gestes de confiance (`isTrusted`) de la personne remontent au processus principal :
 * clic sur un élément actionnable, saisie terminée (un seul envoi par champ, jamais par frappe), choix
 * dans une liste, case cochée, envoi de formulaire, Entrée. Jamais la valeur d'un champ sensible.
 * Écrit sans dépendre du DOM réel (scripts/test-demonstration.js le joue sur un faux document).
 * ---------------------------------------------------------------------------------------------- */
// demonstration:start
function installDemonstrationRecorder({ doc, send }) {
  const MAX_TARGET = 120;
  const MAX_NAME = 100;
  const MAX_VALUE = 200;
  const BUTTON_TYPES = ['button', 'submit', 'reset', 'image'];
  const NO_TEXT_TYPES = ['checkbox', 'radio', 'file', 'hidden', ...BUTTON_TYPES];
  const ACTIONABLE_ROLES = ['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'checkbox', 'radio', 'treeitem'];
  // Même classification que les agents (agent-cdp.js, isSensitiveField) ; le test vérifie qu'elles s'accordent.
  const SENSITIVE_AUTOCOMPLETE = [
    'current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc', 'cc-exp', 'cc-exp-month', 'cc-exp-year',
    'cc-name', 'cc-given-name', 'cc-family-name', 'cc-type',
  ];
  const SENSITIVE_NAME = /(passw|mot[\s_-]*de[\s_-]*passe|\bpwd\b|card[\s_-]*num|cardnumber|num[ée]ro[\s_-]*de[\s_-]*carte|\bcvc\b|\bcvv\b|\bcsc\b|security[\s_-]*code|cryptogramme|\biban\b|\bbic\b|\bswift\b|\botp\b|one[\s_-]*time[\s_-]*(code|password)|code[\s_-]*(de[\s_-]*)?v[ée]rification|\bpin\b)/i;

  let active = false;
  /** Champ → dernière valeur envoyée (une saisie n'est envoyée qu'une fois). */
  let reported = new WeakMap();
  /** Champs modifiés par une frappe de confiance depuis le dernier envoi. */
  let dirty = new WeakSet();
  /** Zone éditable (contenteditable) → texte au moment où elle a pris le focus. */
  let editStart = new WeakMap();

  const collapse = (value, max) => {
    const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return max && text.length > max ? `${text.slice(0, max - 1)}…` : text;
  };
  const fold = (value) => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const tagOf = (el) => String((el && el.tagName) || '').toLowerCase();
  const attr = (el, name) => (el && typeof el.getAttribute === 'function' ? el.getAttribute(name) : null);
  const inputType = (el) => String(attr(el, 'type') || 'text').toLowerCase();
  const isElement = (el) => Boolean(el && typeof el.getAttribute === 'function' && el.tagName);

  function sensitiveField(attributes) {
    const tag = String(attributes.__tag || '').toLowerCase();
    const type = String(attributes.type || '').toLowerCase();
    if (type === 'password') return true;
    if (attributes['data-lasco-autofill'] === 'card') return true;
    if (tag && tag !== 'input' && tag !== 'textarea' && !attributes.contenteditable) return false;
    if (['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'hidden', 'file', 'range', 'color'].includes(type)) return false;
    const autocomplete = String(attributes.autocomplete || '').toLowerCase().split(/\s+/);
    if (autocomplete.some((token) => SENSITIVE_AUTOCOMPLETE.includes(token))) return true;
    const haystack = [attributes.name, attributes.id, attributes['aria-label'], attributes.placeholder, attributes['data-testid']]
      .filter(Boolean)
      .join(' ');
    return SENSITIVE_NAME.test(fold(haystack));
  }

  function attributesOf(el) {
    const out = { __tag: tagOf(el) };
    for (const name of ['type', 'autocomplete', 'name', 'id', 'aria-label', 'placeholder', 'data-testid', 'data-lasco-autofill', 'contenteditable']) {
      const value = attr(el, name);
      if (value != null) out[name] = String(value).slice(0, 200);
    }
    if (el && el.isContentEditable && out.contenteditable == null) out.contenteditable = 'true';
    return out;
  }

  function isEditableRoot(el) {
    return Boolean(el && el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable));
  }

  function editableRootOf(el) {
    let node = el;
    while (node && node.isContentEditable && node.parentElement && node.parentElement.isContentEditable) node = node.parentElement;
    return node && node.isContentEditable ? node : null;
  }

  /** Champ de texte (saisie) : input texte, textarea, zone éditable. */
  function isTextField(el) {
    const tag = tagOf(el);
    if (tag === 'textarea') return true;
    if (tag === 'input') return !NO_TEXT_TYPES.includes(inputType(el));
    return Boolean(el && el.isContentEditable);
  }

  function isFormControl(el) {
    const tag = tagOf(el);
    return tag === 'select' || tag === 'textarea' || (tag === 'input' && !BUTTON_TYPES.includes(inputType(el))) || Boolean(el && el.isContentEditable);
  }

  function roleOf(el) {
    const explicit = attr(el, 'role');
    if (explicit) return String(explicit).split(/\s+/)[0];
    const tag = tagOf(el);
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'form') return 'form';
    if (tag === 'input') {
      const type = inputType(el);
      if (BUTTON_TYPES.includes(type)) return 'button';
      if (type === 'checkbox' || type === 'radio') return type;
      if (type === 'search') return 'searchbox';
      if (type === 'range') return 'slider';
      return 'textbox';
    }
    if (el && el.isContentEditable) return 'textbox';
    return 'generic';
  }

  function nameOf(el) {
    const aria = attr(el, 'aria-label');
    if (aria && aria.trim()) return collapse(aria, MAX_NAME);
    const labelledBy = attr(el, 'aria-labelledby');
    if (labelledBy && doc && typeof doc.getElementById === 'function') {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => {
          const node = doc.getElementById(id);
          return node ? node.innerText || node.textContent || '' : '';
        })
        .join(' ');
      if (text.trim()) return collapse(text, MAX_NAME);
    }
    const tag = tagOf(el);
    if (tag === 'form') {
      return collapse(attr(el, 'name') || attr(el, 'title') || attr(el, 'id') || '', MAX_NAME);
    }
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (tag === 'input' && BUTTON_TYPES.includes(inputType(el))) {
        return collapse(el.value || attr(el, 'alt') || attr(el, 'title') || '', MAX_NAME);
      }
      const label = el.labels && el.labels[0] ? el.labels[0].innerText || el.labels[0].textContent || '' : '';
      // Jamais la valeur d'un champ comme nom : seulement son libellé.
      return collapse(label || attr(el, 'placeholder') || attr(el, 'title') || attr(el, 'name') || '', MAX_NAME);
    }
    if (el && el.isContentEditable) return collapse(attr(el, 'placeholder') || attr(el, 'title') || '', MAX_NAME);
    const text = (el && (el.innerText || el.textContent)) || '';
    if (text.trim()) return collapse(text, MAX_NAME);
    return collapse(attr(el, 'title') || attr(el, 'alt') || '', MAX_NAME);
  }

  function targetOf(el) {
    const role = roleOf(el);
    const name = nameOf(el);
    return collapse(name ? `${role} ${name}` : role, MAX_TARGET);
  }

  function emit(action, el, value) {
    if (!active || !isElement(el)) return;
    const field = attributesOf(el);
    const sensitive = sensitiveField(field);
    const payload = { action, target: targetOf(el), field };
    if (sensitive) payload.sensitive = true;
    if (!sensitive && attr(el, 'data-lasco-autofill') == null && value != null) {
      const text = String(value).trim().slice(0, MAX_VALUE);
      if (text) payload.value = text;
    }
    send(payload);
  }

  function fieldValue(el) {
    if (tagOf(el) === 'input' || tagOf(el) === 'textarea') return String(el.value == null ? '' : el.value);
    return String(el.innerText || el.textContent || '');
  }

  /** Saisie terminée d'un champ : envoyée une fois, avec la valeur finale. */
  function reportFill(el) {
    const value = fieldValue(el);
    if (reported.get(el) === value) return;
    reported.set(el, value);
    dirty.delete(el);
    emit('fill', el, value);
  }

  function actionableFrom(start) {
    let node = start;
    for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
      if (!isElement(node)) continue;
      const tag = tagOf(node);
      if (tag === 'label') return null; // la case ou le champ lié envoie son propre geste
      if (isFormControl(node)) return null; // saisie, choix et cases : `change` s'en charge
      if (tag === 'a' && attr(node, 'href') != null) return node;
      if (tag === 'button' || tag === 'summary') return node;
      if (tag === 'input' && BUTTON_TYPES.includes(inputType(node))) return node;
      const role = attr(node, 'role');
      if (role && ACTIONABLE_ROLES.includes(String(role).split(/\s+/)[0])) return node;
      if (attr(node, 'onclick') != null) return node;
      if (tag === 'body' || tag === 'html') return null;
    }
    return null;
  }

  function onClick(event) {
    if (!active || !event.isTrusted || (event.button != null && event.button !== 0)) return;
    const el = actionableFrom(event.target);
    if (!el || attr(el, 'aria-disabled') === 'true' || el.disabled) return;
    emit('click', el);
  }

  function onInput(event) {
    if (!active || !event.isTrusted) return;
    const el = event.target;
    if (isTextField(el) && !el.isContentEditable) dirty.add(el);
  }

  function onChange(event) {
    if (!active || !event.isTrusted) return;
    const el = event.target;
    const tag = tagOf(el);
    if (tag === 'select') {
      const chosen = Array.from(el.options || []).filter((option) => option.selected).map((option) => collapse(option.text || option.label || option.value, 80));
      emit('select', el, chosen.join(', '));
      return;
    }
    if (tag === 'input' && (inputType(el) === 'checkbox' || inputType(el) === 'radio')) {
      emit('check', el, el.checked ? 'true' : 'false');
      return;
    }
    if (tag === 'input' && inputType(el) === 'file') {
      emit('fill', el); // nom du fichier local : jamais envoyé
      return;
    }
    if (tag === 'input' || tag === 'textarea') reportFill(el);
  }

  function onFocusIn(event) {
    if (!active || !event.isTrusted) return;
    const root = editableRootOf(event.target);
    if (root && !editStart.has(root)) editStart.set(root, fieldValue(root));
  }

  function flushEditable(root) {
    if (!root || !editStart.has(root)) return;
    const value = fieldValue(root);
    if (value === editStart.get(root)) return;
    editStart.set(root, value);
    reportFill(root);
  }

  function onFocusOut(event) {
    if (!active || !event.isTrusted) return;
    const root = editableRootOf(event.target);
    if (!root || !isEditableRoot(root)) return;
    flushEditable(root);
    editStart.delete(root);
  }

  function onKeyDown(event) {
    if (!active || !event.isTrusted || event.key !== 'Enter' || event.isComposing) return;
    const el = event.target;
    if (event.shiftKey || !isTextField(el) || tagOf(el) === 'textarea') return;
    // La saisie avant la touche, dans l'ordre (`change` vient après Entrée).
    if (el.isContentEditable) flushEditable(editableRootOf(el));
    else if (dirty.has(el)) reportFill(el);
    const target = el.isContentEditable ? editableRootOf(el) || el : el;
    emit('key', target, 'Enter');
  }

  function onSubmit(event) {
    if (!active || !event.isTrusted) return;
    const form = event.target;
    if (tagOf(form) !== 'form') return;
    let name = nameOf(form);
    if (!name && event.submitter) name = nameOf(event.submitter);
    send({ action: 'submit', target: collapse(name ? `form ${name}` : 'form', MAX_TARGET), field: { __tag: 'form' } });
  }

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('input', onInput, true);
    doc.addEventListener('change', onChange, true);
    doc.addEventListener('focusin', onFocusIn, true);
    doc.addEventListener('focusout', onFocusOut, true);
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('submit', onSubmit, true);
  }

  return {
    setActive(value) {
      active = Boolean(value);
      reported = new WeakMap();
      dirty = new WeakSet();
      editStart = new WeakMap();
    },
    isActive: () => active,
    sensitiveField,
    targetOf,
  };
}
// demonstration:end

{
  const recorder = installDemonstrationRecorder({
    doc: document,
    send: (payload) => ipcRenderer.send('lasco-demo:action', payload),
  });
  ipcRenderer.on('lasco-demo:recording', (_event, state) => {
    const next = Boolean(state && state.active === true);
    if (next !== recorder.isActive()) recorder.setActive(next);
  });
}
