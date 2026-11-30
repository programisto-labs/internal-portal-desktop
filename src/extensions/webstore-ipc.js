'use strict';

/**
 * Page du Chrome Web Store dans un onglet web (docs/extensions.md).
 *
 * `electron-chrome-web-store` émule `chrome.webstorePrivate`, mais ses messages partent d'une
 * page web. La barrière IPC les refusait : le store n'obtenait jamais « installable » et laissait
 * « Ajouter à Google Chrome » grisé (il grise aussi un navigateur dont les marques client ne sont
 * pas celles de Chrome). Ce fichier :
 * - liste les canaux à ouvrir dans la barrière (le gestionnaire ne répond que pour cette origine) ;
 * - si le bouton d'installation reste désactivé, le réactive et installe par l'identifiant de
 *   l'adresse, le même chemin que le champ « Adresse ou identifiant » (`installFromStore`).
 *
 * Préchargement de la session des onglets web (sandbox) : `require` local interdit, tout est ici.
 * Hors de cette origine, rien n'est branché.
 */

const EXTENSION_ID = /^[a-p]{32}$/;

const WEBSTORE_IPC_CHANNELS = [
  'chromeWebstore.beginInstall',
  'chromeWebstore.completeInstall',
  'chromeWebstore.enableAppLauncher',
  'chromeWebstore.getBrowserLogin',
  'chromeWebstore.getExtensionStatus',
  'chromeWebstore.getFullChromeVersion',
  'chromeWebstore.getIsLauncherEnabled',
  'chromeWebstore.getMV2DeprecationStatus',
  'chromeWebstore.getReferrerChain',
  'chromeWebstore.getStoreLogin',
  'chromeWebstore.getWebGLStatus',
  'chromeWebstore.install',
  'chromeWebstore.isInIncognitoMode',
  'chromeWebstore.isPendingCustodianApproval',
  'chromeWebstore.setStoreLogin',
  'chrome.runtime.getManifest',
  'chrome.management.getAll',
  'chrome.management.setEnabled',
  'chrome.management.uninstall',
];

function isChromeWebStoreUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  let url;
  try {
    url = new URL(value);
  } catch (_) {
    return false;
  }
  return url.protocol === 'https:' && url.hostname === 'chromewebstore.google.com';
}

/** Identifiant d'une page de détail du store (`/detail/…/<id>`). Ailleurs : null. */
function extensionIdFromStorePage(pageUrl) {
  if (!isChromeWebStoreUrl(pageUrl)) return null;
  const id = new URL(pageUrl).pathname.split('/').filter(Boolean).reverse().find((part) => EXTENSION_ID.test(part));
  return id || null;
}

function isInstallButtonLabel(text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  // `\b` ignore « à » (pas un caractère de mot) : le séparateur est l'espace.
  if (!value || /^(?:supprimer|remove|enlever)(?:\s|$)/i.test(value)) return false;
  return /^(?:ajouter à|add to)(?:\s|$)/i.test(value) && /\b(?:chrome|lasco|chromium)\b/i.test(value);
}

/**
 * Le store a laissé le bouton grisé : on le reprend. Un bouton déjà actif passe par
 * `chrome.webstorePrivate` (le script du store). Sans identifiant dans l'adresse, rien.
 */
function shouldTakeOverInstallButton({ pageUrl, label, disabled }) {
  return Boolean(disabled) && isInstallButtonLabel(label) && Boolean(extensionIdFromStorePage(pageUrl));
}

/**
 * Canal du store + cadre : `handle` seulement sur https://chromewebstore.google.com.
 * La barrière autorise le canal pour toute page web ; le gestionnaire ignore le reste.
 */
function webstoreIpcDecision(channel, frameUrl) {
  if (!WEBSTORE_IPC_CHANNELS.includes(channel)) return 'ignore';
  return isChromeWebStoreUrl(frameUrl) ? 'handle' : 'drop';
}

function buttonLabel(el) {
  const text = String((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  if (text) return text;
  return el && el.getAttribute ? String(el.getAttribute('aria-label') || '') : '';
}

function isDisabledControl(el) {
  if (!el) return false;
  if (el.disabled === true) return true;
  if (!el.getAttribute) return false;
  return el.getAttribute('disabled') != null || el.getAttribute('aria-disabled') === 'true';
}

function renameToLasco(el) {
  if (!el || typeof document === 'undefined' || typeof document.createTreeWalker !== 'function') return;
  const label = buttonLabel(el);
  if (!/chrome/i.test(label)) return;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeValue && node.nodeValue.trim()) nodes.push(node);
  }
  if (nodes.length === 0) return;
  // Le libellé est souvent coupé (« Google » / « Chrome ») : un seul nœud, le reste vidé.
  nodes[0].nodeValue = /ajouter/i.test(label) ? 'Ajouter à Lasco' : 'Add to Lasco';
  for (const extra of nodes.slice(1)) extra.nodeValue = '';
}

function enableControl(el) {
  if (el.disabled) el.disabled = false;
  if (el.removeAttribute && el.hasAttribute && el.hasAttribute('disabled')) el.removeAttribute('disabled');
  if (el.getAttribute && el.setAttribute && el.getAttribute('aria-disabled') === 'true') el.setAttribute('aria-disabled', 'false');
  if (el.style && el.style.pointerEvents !== 'auto') el.style.pointerEvents = 'auto';
  if (el.dataset && el.dataset.lascoStoreInstall !== '1') el.dataset.lascoStoreInstall = '1';
  renameToLasco(el);
}

function eachControl(root, visit, seen) {
  if (!root || typeof root.querySelectorAll !== 'function' || seen.has(root)) return;
  seen.add(root);
  for (const el of root.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"]')) visit(el);
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) eachControl(el.shadowRoot, visit, seen);
  }
}

function considerControl(el, pageUrl) {
  if (!el) return;
  if (el.dataset && el.dataset.lascoStoreInstall === '1') {
    if (isDisabledControl(el)) enableControl(el);
    return;
  }
  if (!shouldTakeOverInstallButton({ pageUrl, label: buttonLabel(el), disabled: isDisabledControl(el) })) return;
  enableControl(el);
}

function scanStoreInstallButtons(pageUrl) {
  if (typeof document === 'undefined' || !extensionIdFromStorePage(pageUrl)) return;
  // Les mutations d'un shadow root ne remontent pas au document : on reparcourt les racines.
  eachControl(document, (el) => considerControl(el, pageUrl), new Set());
}

function installStorePage() {
  const { ipcRenderer } = require('electron');
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    // setTimeout, pas requestAnimationFrame : un onglet en arrière-plan ne peint pas,
    // et le bouton resterait grisé.
    setTimeout(() => {
      queued = false;
      try {
        scanStoreInstallButtons(location.href);
      } catch (_) {
        // Page en cours de fermeture.
      }
    }, 0);
  };

  document.addEventListener(
    'click',
    (event) => {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      const control = path.find((node) => node && node.dataset && node.dataset.lascoStoreInstall === '1');
      if (!control) return;
      const id = extensionIdFromStorePage(location.href);
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      void ipcRenderer.invoke('chromeWebstore.beginInstall', { id }).catch(() => {});
    },
    true,
  );

  const roots = new Set();
  const observer = typeof MutationObserver === 'function' ? new MutationObserver(schedule) : null;
  const watch = (root) => {
    if (!observer || !root || roots.has(root)) return;
    roots.add(root);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['disabled', 'aria-disabled'],
    });
    if (typeof root.querySelectorAll !== 'function') return;
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) watch(el.shadowRoot);
    }
  };
  const start = () => {
    watch(document.documentElement || document);
    schedule();
    // Le bouton vit dans un shadow root créé après le premier passage.
    const timer = setInterval(() => {
      watch(document.documentElement || document);
      schedule();
    }, 400);
    window.addEventListener('pagehide', () => clearInterval(timer), { once: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

if (typeof location !== 'undefined' && typeof document !== 'undefined' && isChromeWebStoreUrl(location.href)) {
  try {
    installStorePage();
  } catch (_) {
    // Sans Electron (tests) ou page déjà détruite : la page du store reste celle de Google.
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    WEBSTORE_IPC_CHANNELS,
    isChromeWebStoreUrl,
    extensionIdFromStorePage,
    isInstallButtonLabel,
    shouldTakeOverInstallButton,
    webstoreIpcDecision,
  };
}
