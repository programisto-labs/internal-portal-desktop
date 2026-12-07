'use strict';

/**
 * `chrome.sidePanel` (docs/extensions.md) : état par extension (options globales / par onglet,
 * comportement au clic), résolution du chemin à afficher, géométrie du panneau à droite.
 *
 * L'hôte visuel (`WebContentsView`) vit dans le gestionnaire d'onglets ; ce module ne connaît
 * que l'état et les calculs de layout.
 */

const DEFAULT_PANEL_WIDTH = 360;
const MIN_PAGE_WIDTH = 320;

function normalizePath(path) {
  if (typeof path !== 'string' || !path.trim()) return null;
  return path.replace(/^\//, '');
}

function createSidePanelState() {
  /** @type {Map<string, { behavior: { openPanelOnActionClick: boolean }, global: { path: string|null, enabled: boolean }, tabs: Map<number, { path?: string|null, enabled?: boolean }> }>} */
  const byExtension = new Map();

  function ensure(extensionId) {
    let state = byExtension.get(extensionId);
    if (!state) {
      state = {
        behavior: { openPanelOnActionClick: false },
        global: { path: null, enabled: true },
        tabs: new Map(),
      };
      byExtension.set(extensionId, state);
    }
    return state;
  }

  function seedFromManifest(extensionId, manifest) {
    const state = ensure(extensionId);
    const defaultPath = normalizePath(manifest && manifest.side_panel && manifest.side_panel.default_path);
    if (defaultPath && !state.global.path) {
      state.global = { path: defaultPath, enabled: true };
    }
    return getOptions(extensionId);
  }

  function setOptions(extensionId, options = {}) {
    const state = ensure(extensionId);
    const patch = {};
    if (Object.prototype.hasOwnProperty.call(options, 'path')) {
      patch.path = normalizePath(options.path);
    }
    if (Object.prototype.hasOwnProperty.call(options, 'enabled')) {
      patch.enabled = Boolean(options.enabled);
    }
    if (typeof options.tabId === 'number') {
      const prev = state.tabs.get(options.tabId) || {};
      state.tabs.set(options.tabId, { ...prev, ...patch });
    } else {
      state.global = { ...state.global, ...patch };
    }
    return getOptions(extensionId, typeof options.tabId === 'number' ? { tabId: options.tabId } : {});
  }

  function getOptions(extensionId, { tabId } = {}) {
    const state = ensure(extensionId);
    if (typeof tabId === 'number' && state.tabs.has(tabId)) {
      const tab = state.tabs.get(tabId);
      return {
        path: tab.path !== undefined ? tab.path : state.global.path,
        enabled: tab.enabled !== undefined ? tab.enabled : state.global.enabled,
      };
    }
    return { path: state.global.path, enabled: state.global.enabled };
  }

  function setPanelBehavior(extensionId, behavior = {}) {
    const state = ensure(extensionId);
    if (Object.prototype.hasOwnProperty.call(behavior, 'openPanelOnActionClick')) {
      state.behavior.openPanelOnActionClick = Boolean(behavior.openPanelOnActionClick);
    }
    return getPanelBehavior(extensionId);
  }

  function getPanelBehavior(extensionId) {
    return { ...ensure(extensionId).behavior };
  }

  /**
   * Options effectives pour un onglet (Electron `webContents.id`), plus le comportement au clic.
   * `enabled` est faux sans chemin, même si le manifeste n'a pas désactivé le panneau.
   */
  function resolveForTab(extensionId, tabId) {
    const options = getOptions(extensionId, typeof tabId === 'number' ? { tabId } : {});
    const path = options.path;
    const enabled = options.enabled !== false && Boolean(path);
    return {
      path,
      enabled,
      openPanelOnActionClick: ensure(extensionId).behavior.openPanelOnActionClick,
    };
  }

  function panelUrl(extensionId, path) {
    const clean = normalizePath(path);
    if (!extensionId || !clean) return null;
    return `chrome-extension://${extensionId}/${clean}`;
  }

  function removeExtension(extensionId) {
    byExtension.delete(extensionId);
  }

  function getLayout() {
    return { side: 'right' };
  }

  return {
    seedFromManifest,
    setOptions,
    getOptions,
    setPanelBehavior,
    getPanelBehavior,
    resolveForTab,
    panelUrl,
    removeExtension,
    getLayout,
  };
}

/**
 * Découpe la zone de contenu : page à gauche, panneau à droite.
 * Si la largeur ne permet pas les deux (page < MIN_PAGE_WIDTH), le panneau disparaît.
 */
function computeSidePanelLayout(bounds, { panelWidth = DEFAULT_PANEL_WIDTH, minPageWidth = MIN_PAGE_WIDTH } = {}) {
  if (!bounds || !(bounds.width > 0) || !(bounds.height > 0)) {
    return { page: null, panel: null };
  }
  const width = Math.max(0, Math.round(bounds.width));
  const height = Math.max(0, Math.round(bounds.height));
  const x = Math.round(bounds.x || 0);
  const y = Math.round(bounds.y || 0);
  const usable = Math.min(panelWidth, Math.max(0, width - minPageWidth));
  if (usable < 1) {
    return {
      page: { x, y, width, height },
      panel: null,
    };
  }
  return {
    page: { x, y, width: width - usable, height },
    panel: { x: x + width - usable, y, width: usable, height },
  };
}

/**
 * Toggle sémantique : même extension déjà ouverte → fermer ; autre ou rien → ouvrir celle-ci.
 * @returns {'open'|'close'}
 */
function nextSidePanelToggle(currentExtensionId, nextExtensionId) {
  if (currentExtensionId && currentExtensionId === nextExtensionId) return 'close';
  return 'open';
}

module.exports = {
  createSidePanelState,
  computeSidePanelLayout,
  nextSidePanelToggle,
  DEFAULT_PANEL_WIDTH,
  MIN_PAGE_WIDTH,
};
