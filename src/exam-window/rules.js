'use strict';

/**
 * Mode examen sécurisé (docs/exam-mode.md) : règles pures, sans Electron, testables.
 *
 * - adresse d'une épreuve acceptée par `examMode.start` ;
 * - adresses où la fenêtre d'examen peut aller (épreuves, connexion au portail) ;
 * - défi du serveur et preuve HMAC (la clé reste dans le processus principal) ;
 * - raccourcis bloqués et menu minimal pendant l'épreuve.
 */

const crypto = require('crypto');
const { urlOrigin } = require('../url-origin');

/** Une épreuve est une page du portail sous ce chemin. */
const EXAM_PATH_MARKER = '/dashboard/mes-epreuves/';
/** Paramètre posé par le portail sur l'adresse d'une épreuve ouverte dans Lasco Desktop sécurisé. */
const EXAM_QUERY_FLAG = 'lascoExam';
/** Préfixe signé : une preuve d'examen ne vaut pour rien d'autre. */
const PROOF_PREFIX = 'lasco-exam-v1:';
/** Longueur minimale de la clé d'attestation. */
const MIN_KEY_LENGTH = 32;
const TITLE_MAX_LENGTH = 120;
const DEFAULT_TITLE = 'Épreuve — Lasco';
/** Canaux du preload de la fenêtre d'examen : les seuls qu'elle peut appeler (barrière IPC). */
const EXAM_WINDOW_CHANNELS = Object.freeze(['exam-mode-attest', 'exam-mode-finish']);
/** Message envoyé à la page de la fenêtre d'examen. */
const EXAM_INCIDENT_CHANNEL = 'exam-mode-incident';
const INCIDENT_TYPES = Object.freeze(['blur', 'return', 'hidden']);

const CHALLENGE_RE = /^[0-9a-f]{64}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/i;

function isValidChallenge(challenge) {
  return typeof challenge === 'string' && CHALLENGE_RE.test(challenge);
}

/**
 * Adresse d'une épreuve : même origine que le portail, chemin qui contient `/dashboard/mes-epreuves/`,
 * paramètre `lascoExam=1`. Renvoie `{ ok: true, url, examPrefix }`, `examPrefix` = chemin jusqu'à
 * `/dashboard/mes-epreuves/` compris (les autres pages de la fenêtre doivent commencer par lui).
 */
function validateExamUrl(url, portalOrigin) {
  if (typeof url !== 'string' || url.length > 4096) return { ok: false, error: 'invalid-url' };
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    return { ok: false, error: 'invalid-url' };
  }
  const origin = urlOrigin(parsed);
  if (!origin || !portalOrigin || origin !== urlOrigin(portalOrigin)) return { ok: false, error: 'invalid-url' };
  if (parsed.username || parsed.password) return { ok: false, error: 'invalid-url' };
  const index = parsed.pathname.indexOf(EXAM_PATH_MARKER);
  if (index < 0) return { ok: false, error: 'invalid-url' };
  if (parsed.searchParams.get(EXAM_QUERY_FLAG) !== '1') return { ok: false, error: 'invalid-url' };
  return { ok: true, url: parsed.href, examPrefix: parsed.pathname.slice(0, index + EXAM_PATH_MARKER.length) };
}

/**
 * Pages de connexion du portail, pour se reconnecter si la session a expiré pendant l'épreuve
 * (routes du portail : `/login`, `/login/azure-callback`, `/callback`, `/auth/callback`,
 * `/auth/microsoft-callback`, `/<espace>/login`, `/<espace>/callback`, `/<espace>/workspace/login`,
 * `/<espace>/<entité>/login`, `/<espace>/<entité>/login/microsoft-callback`).
 */
function isPortalAuthPath(pathname) {
  if (typeof pathname !== 'string') return false;
  const s = pathname.split('/').filter(Boolean);
  const slug = (x) => typeof x === 'string' && SLUG_RE.test(x);
  const is = (...parts) => s.length === parts.length && parts.every((p, i) => (p === null ? slug(s[i]) : s[i] === p));
  return (
    is('login') ||
    is('login', 'azure-callback') ||
    is('callback') ||
    is('auth', 'callback') ||
    is('auth', 'microsoft-callback') ||
    is(null, 'login') ||
    is(null, 'callback') ||
    is(null, 'workspace', 'login') ||
    is(null, null, 'login') ||
    is(null, null, 'login', 'microsoft-callback')
  );
}

/**
 * Où la fenêtre d'examen peut aller (cadre principal) :
 * - même origine que le portail, chemin qui commence par `examPrefix` (les épreuves de la même entité) ;
 * - même origine, page de connexion du portail (`isPortalAuthPath`) ;
 * - fournisseur de connexion du portail (Microsoft, Google) ou serveur de l'API pour l'autorisation
 *   (`isAuthProviderUrl`, mêmes règles que la fenêtre principale).
 * Tout le reste est bloqué.
 */
function isAllowedExamNavigation(url, { portalOrigin, examPrefix, isAuthProviderUrl } = {}) {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch (_) {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  const origin = urlOrigin(parsed);
  if (origin && portalOrigin && origin === urlOrigin(portalOrigin)) {
    if (typeof examPrefix === 'string' && examPrefix.endsWith(EXAM_PATH_MARKER) && parsed.pathname.startsWith(examPrefix)) {
      return true;
    }
    return isPortalAuthPath(parsed.pathname);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  try {
    return typeof isAuthProviderUrl === 'function' && Boolean(isAuthProviderUrl(parsed.href));
  } catch (_) {
    return false;
  }
}

/** Titre de la fenêtre : texte sans caractère de contrôle, 120 caractères au plus. */
function normalizeExamTitle(title) {
  const text = typeof title === 'string' ? title.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return text ? text.slice(0, TITLE_MAX_LENGTH) : DEFAULT_TITLE;
}

/** Clé d'attestation valable (32 caractères au moins), sinon `null`. */
function normalizeAttestationKey(key) {
  return typeof key === 'string' && key.length >= MIN_KEY_LENGTH ? key : null;
}

/**
 * Clé de cette version de Lasco : en développement (`NODE_ENV=development`), la variable
 * `LASCO_EXAM_ATTESTATION_KEY` ; sinon le module généré au build (`attestation-key.generated.js`).
 * Jamais journalisée.
 */
function resolveAttestationKey({ isDev, env, loadGenerated }) {
  if (isDev) {
    const fromEnv = normalizeAttestationKey(env && env.LASCO_EXAM_ATTESTATION_KEY);
    if (fromEnv) return fromEnv;
  }
  try {
    return normalizeAttestationKey(typeof loadGenerated === 'function' ? loadGenerated() : null);
  } catch (_) {
    return null;
  }
}

/** Preuve : HMAC-SHA256(clé, `lasco-exam-v1:<défi>`), en hexadécimal minuscule. */
function examProof(key, challenge) {
  if (!normalizeAttestationKey(key)) throw new Error('missing attestation key');
  if (!isValidChallenge(challenge)) throw new Error('invalid challenge');
  return crypto.createHmac('sha256', key).update(`${PROOF_PREFIX}${challenge}`, 'utf8').digest('hex');
}

/** Chaque défi n'est attesté qu'une fois par fenêtre. */
function createChallengeLedger() {
  const used = new Set();
  return {
    claim(challenge) {
      if (!isValidChallenge(challenge) || used.has(challenge)) return false;
      used.add(challenge);
      return true;
    },
    has: (challenge) => used.has(challenge),
  };
}

function examIncident(type, now = Date.now()) {
  if (!INCIDENT_TYPES.includes(type)) throw new Error(`unknown incident ${type}`);
  return { type, at: new Date(now).toISOString() };
}

/**
 * Raccourcis des outils de développement, bloqués dans la fenêtre d'examen :
 * F12, ⌘⌥I / ⌘⌥J / ⌘⌥C / ⌘⌥U (macOS), Ctrl+Maj+I / J / C et Ctrl+U (Windows, Linux).
 */
function isDevToolsShortcut(input, isMac) {
  if (!input || (input.type && input.type !== 'keyDown')) return false;
  const key = String(input.key || '').toLowerCase();
  const code = String(input.code || '');
  if (key === 'f12' || code === 'F12') return true;
  const letter = code.startsWith('Key') ? code.slice(3).toLowerCase() : key;
  if (isMac) {
    if (input.meta && input.alt && ['i', 'j', 'c', 'u'].includes(letter)) return true;
    return false;
  }
  if (input.control && input.shift && ['i', 'j', 'c'].includes(letter)) return true;
  if (input.control && !input.shift && !input.alt && letter === 'u') return true;
  return false;
}

/**
 * Menu de l'app pendant l'épreuve : « Quitter » (avec la même confirmation que la fermeture) et
 * Édition (annuler, couper, copier, coller, tout sélectionner) pour écrire dans la copie.
 * Ni nouvel onglet, ni nouvelle fenêtre, ni Réglages, ni outils de développement.
 */
function buildExamMenuTemplate({ isMac, requestClose }) {
  const quit = { label: isMac ? 'Quitter Lasco' : 'Quitter', accelerator: 'CmdOrCtrl+Q', click: () => requestClose() };
  const edit = {
    label: 'Édition',
    submenu: [
      { role: 'undo', label: 'Annuler' },
      { role: 'redo', label: 'Rétablir' },
      { type: 'separator' },
      { role: 'cut', label: 'Couper' },
      { role: 'copy', label: 'Copier' },
      { role: 'paste', label: 'Coller' },
      { role: 'selectAll', label: 'Tout sélectionner' },
    ],
  };
  if (isMac) return [{ label: 'Lasco', submenu: [quit] }, edit];
  return [{ label: 'Fichier', submenu: [quit] }, edit];
}

module.exports = {
  EXAM_PATH_MARKER,
  EXAM_QUERY_FLAG,
  PROOF_PREFIX,
  MIN_KEY_LENGTH,
  DEFAULT_TITLE,
  EXAM_WINDOW_CHANNELS,
  EXAM_INCIDENT_CHANNEL,
  INCIDENT_TYPES,
  isValidChallenge,
  validateExamUrl,
  isPortalAuthPath,
  isAllowedExamNavigation,
  normalizeExamTitle,
  normalizeAttestationKey,
  resolveAttestationKey,
  examProof,
  createChallengeLedger,
  examIncident,
  isDevToolsShortcut,
  buildExamMenuTemplate,
};
