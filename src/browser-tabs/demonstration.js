'use strict';

/**
 * Mode apprentissage du portail (docs/demonstration.md) : pendant un enregistrement, les gestes de
 * confiance faits dans les onglets web d'une fenêtre (clic, saisie terminée, choix, case, envoi, Entrée)
 * remontent au portail, qui les ajoute au journal de la démonstration.
 *
 * Le runtime de page (fin de password-preload.js, monde isolé) envoie `lasco-demo:action` ; ce contrôleur
 * vérifie tout à nouveau (action connue, adresse web, pas une page du portail, pas un geste d'agent) et
 * retire la valeur de tout champ sensible avec la classification des agents (`isSensitiveField`).
 */
const { isSensitiveField } = require('./agent-cdp');
const { sanitizeBrowserUrl } = require('./url');

const ACTIONS = new Set(['click', 'fill', 'select', 'check', 'submit', 'key']);
/** Actions qui peuvent porter une valeur (texte saisi, option choisie, case cochée, touche). */
const VALUE_ACTIONS = new Set(['fill', 'select', 'check', 'key']);
const MAX_TARGET = 120;
const MAX_VALUE = 200;
/** Un enregistrement oublié (portail rechargé, fenêtre fermée en cours) s'arrête de lui-même. */
const MAX_RECORDING_MS = 2 * 60 * 60 * 1000;
/** Gestes ignorés pendant une action d'agent et juste après (CDP produit des événements de confiance). */
const AGENT_QUIET_MS = 800;
const ACTION_CHANNEL = 'browser-tab-demonstration-action';
const RECORDING_PAGE_CHANNEL = 'lasco-demo:recording';
const DEMONSTRATION_PAGE_CHANNELS = ['lasco-demo:action'];

const ATTRIBUTE_KEYS = [
  '__tag', 'type', 'autocomplete', 'name', 'id', 'aria-label', 'placeholder', 'data-testid', 'data-lasco-autofill', 'contenteditable',
];

function clip(value, max) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Attributs du champ envoyés par la page : chaînes courtes seulement. */
function fieldAttributes(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of ATTRIBUTE_KEYS) {
    const value = raw[key];
    if (typeof value === 'string') out[key] = value.slice(0, 200);
  }
  return out;
}

/**
 * Un geste de la page → action du contrat (`DesktopDemonstrationAction`) sans `tabId` ni `url`, ou `null`.
 * Toute valeur d'un champ sensible, ou rempli par Lasco depuis le Coffre ou une adresse, est retirée.
 */
function sanitizeGesture(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const action = payload.action;
  if (!ACTIONS.has(action)) return null;
  const target = clip(payload.target, MAX_TARGET);
  if (!target) return null;
  const out = { action, target };
  const attributes = fieldAttributes(payload.field);
  const hidden = payload.sensitive === true || isSensitiveField(attributes) || attributes['data-lasco-autofill'] != null;
  if (VALUE_ACTIONS.has(action) && !hidden && typeof payload.value === 'string') {
    const value = String(payload.value).trim().slice(0, MAX_VALUE);
    if (value) out.value = value;
  }
  return out;
}

/**
 * Contrôleur d'une fenêtre. `sendToTabs(channel, payload)` : à tous les onglets vivants ;
 * `isPortalUrl(url)` : page du portail chargée dans un onglet ; `isAgentControlled(tabId)`.
 */
function createDemonstrationController({
  emit,
  sendToTabs,
  sendToTab,
  isPortalUrl = () => false,
  isAgentControlled = () => false,
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let active = false;
  let stopTimer = null;
  /** tabId → { busy, until } : action d'agent en cours sur l'onglet. */
  const agentBusy = new Map();

  function setRecording(payload) {
    const next = Boolean(payload && payload.active === true);
    if (stopTimer) {
      clearTimer(stopTimer);
      stopTimer = null;
    }
    if (next) {
      stopTimer = setTimer(() => setRecording({ active: false }), MAX_RECORDING_MS);
      if (stopTimer && typeof stopTimer.unref === 'function') stopTimer.unref();
    }
    if (next !== active) {
      active = next;
      sendToTabs(RECORDING_PAGE_CHANNEL, { active });
    }
    return { ok: true, active };
  }

  /** Page chargée (le runtime repart éteint à chaque navigation) : lui redire que l'on enregistre. */
  function onTabReady(tabId) {
    if (active) sendToTab(tabId, RECORDING_PAGE_CHANNEL, { active: true });
  }

  function agentQuiet(tabId) {
    const state = agentBusy.get(tabId);
    if (!state) return true;
    if (state.busy > 0) return false;
    if (now() < state.until) return false;
    agentBusy.delete(tabId);
    return true;
  }

  /** Autour d'une action d'agent sur l'onglet : ses clics et saisies ne sont pas ceux de la personne. */
  async function duringAgentAction(tabId, run) {
    const state = agentBusy.get(tabId) || { busy: 0, until: 0 };
    state.busy += 1;
    agentBusy.set(tabId, state);
    try {
      return await run();
    } finally {
      state.busy -= 1;
      state.until = now() + AGENT_QUIET_MS;
    }
  }

  function onMessage(tabId, frameUrl, payload) {
    if (!active || !tabId) return false;
    if (isAgentControlled(tabId) || !agentQuiet(tabId)) return false;
    const url = sanitizeBrowserUrl(String(frameUrl || ''));
    if (!url || isPortalUrl(url)) return false;
    const gesture = sanitizeGesture(payload);
    if (!gesture) return false;
    emit(ACTION_CHANNEL, { tabId, url, ...gesture });
    return true;
  }

  return {
    setRecording,
    isRecording: () => active,
    onTabReady,
    onMessage,
    duringAgentAction,
    forgetTab: (tabId) => agentBusy.delete(tabId),
  };
}

module.exports = {
  createDemonstrationController,
  sanitizeGesture,
  DEMONSTRATION_PAGE_CHANNELS,
  ACTION_CHANNEL,
  RECORDING_PAGE_CHANNEL,
  MAX_RECORDING_MS,
};
