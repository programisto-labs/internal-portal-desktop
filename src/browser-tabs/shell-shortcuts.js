/**
 * Raccourcis de la coquille du portail tapés pendant que le focus est dans une page web
 * (vue native) : la page du portail ne les voit pas. Desktop les relaie sur `browser-tab-shortcut`
 * et le portail les exécute (`DESKTOP_RELAYED_SHELL_SHORTCUTS`, components/portal-browser-tabs.tsx).
 *
 * Mêmes touches que `resolvePortalTabShortcut` (lib/portal-tabs/shortcuts.ts du portail) :
 * - ⌘1–8 / ⌘9 : onglet N / dernier onglet ;
 * - ⌃Tab, ⌃⇧Tab, ⌘⌥→ / ⌘⌥←, ⌘⇧] / ⌘⇧[ : onglet suivant / précédent ;
 * - ⌘⌥1–9 (macOS) / Ctrl+Maj+1–9 : agent N de la colonne ;
 * - ⌘D favori, ⌘Y historique, ⌘/ liste des raccourcis ;
 * - ⌘⇧A / Ctrl+Maj+A : rechercher dans les onglets (comme Chrome).
 * - ⌘⇧\ : onglets côte à côte ; ⌘⇧E : l'agent à côté de la page.
 * - ⌃⌘P (macOS) / Ctrl+Alt+P : incruster l'onglet (docs/tab-preview.md, pas ⌘⇧P, palette des pages comme vscode.dev).
 * La touche physique (`input.code`) compte : sur un clavier AZERTY, ⌘1 donne `key` = « & ».
 *
 * ⌘K / Ctrl+K n'est pas dans cette liste : la coquille l'ouvre déjà (`search-module` sur
 * `app-menu-command`, ou la barre d'adresse de la coquille navigateur). Depuis une page web,
 * `resolveGuestCommandPalette` le relaie sans le voler à un éditeur d'un onglet du portail
 * quand cette page est elle-même le portail (elle ouvre la même palette, et laisse la touche
 * à ses champs).
 */

function digitOf(input) {
  const match = /^(?:Digit|Numpad)([0-9])$/.exec(String(input.code || ''));
  if (match) return Number(match[1]);
  return /^[0-9]$/.test(String(input.key || '')) ? Number(input.key) : null;
}

/**
 * @param {{ key?: string, code?: string, meta?: boolean, control?: boolean, alt?: boolean, shift?: boolean }} input
 * @param {boolean} isMac
 * @returns {string | null} action relayed to the portal shell
 */
function resolveRelayedShellShortcut(input, isMac) {
  if (!input) return null;
  const meta = Boolean(input.meta);
  const control = Boolean(input.control);
  const alt = Boolean(input.alt);
  const shift = Boolean(input.shift);
  const mod = isMac ? meta : control;
  const key = String(input.key || '').toLowerCase();
  const digit = digitOf(input);

  if (digit !== null && digit >= 1) {
    const agentCombo = isMac ? meta && alt && !control && !shift : control && shift && !alt && !meta;
    if (agentCombo) return `agent-${digit}`;
    if (mod && !alt && !shift && !(isMac && control)) {
      return digit === 9 ? 'select-last-tab' : `select-tab-${digit}`;
    }
  }
  if (key === 'tab' && control && !meta && !alt) return shift ? 'previous-tab' : 'next-tab';
  const pipCombo = isMac ? meta && control && !alt : control && alt && !meta;
  if (pipCombo && !shift && (input.code === 'KeyP' || key === 'p')) return 'picture-in-picture';
  if (!mod) return null;
  if (alt && !shift) {
    if (key === 'arrowright') return 'next-tab';
    if (key === 'arrowleft') return 'previous-tab';
    return null;
  }
  if (alt) return null;
  if (key === '/') return 'show-shortcuts';
  if (shift) {
    if (key === 'a') return 'search-tabs';
    // ⌘⇧\ : onglets côte à côte ; ⌘⇧E : l'agent à côté de la page.
    if (input.code === 'Backslash' || key === '\\' || key === '|') return 'toggle-split';
    if (input.code === 'KeyE' || key === 'e') return 'agent-beside';
    if (input.code === 'BracketRight' || key === '}') return 'next-tab';
    if (input.code === 'BracketLeft' || key === '{') return 'previous-tab';
    return null;
  }
  if (key === 'd') return 'toggle-favorite';
  if (key === 'y') return 'open-history';
  return null;
}

/**
 * ⌘K / Ctrl+K tapé dans une page web (before-input-event).
 * @param {{ type?: string, key?: string, code?: string, meta?: boolean, control?: boolean, alt?: boolean, shift?: boolean, isAutoRepeat?: boolean }} input
 * @param {{ isMac: boolean, url?: string, isPortalUrl?: (url: string) => boolean }} ctx
 * @returns {'shell' | 'yield' | null}
 *   shell — ouvrir la palette de la coquille (et empêcher la page de voir la touche) ;
 *   yield — la page est le portail, elle gère déjà la même palette (et ses éditeurs) ;
 *   null — pas ce raccourci.
 */
function resolveGuestCommandPalette(input, ctx) {
  if (!input || !ctx) return null;
  if (input.type && input.type !== 'keyDown') return null;
  if (input.isAutoRepeat) return null;
  const alt = Boolean(input.alt);
  const shift = Boolean(input.shift);
  if (alt || shift) return null;
  const meta = Boolean(input.meta);
  const control = Boolean(input.control);
  const mod = ctx.isMac ? meta && !control : control && !meta;
  if (!mod) return null;
  const key = String(input.key || '').toLowerCase();
  const code = String(input.code || '');
  if (key !== 'k' && code !== 'KeyK') return null;
  if (typeof ctx.isPortalUrl === 'function' && ctx.isPortalUrl(ctx.url || '')) return 'yield';
  return 'shell';
}

/**
 * Branchement `before-input-event` : avale ⌘K hors portail et appelle `onOpen`.
 * @param {{ preventDefault?: () => void } | null} event
 * @param {object} input
 * @param {object} ctx
 * @param {() => void} [onOpen]
 * @returns {'shell' | 'yield' | null}
 */
function handleGuestCommandPaletteKey(event, input, ctx, onOpen) {
  const decision = resolveGuestCommandPalette(input, ctx);
  if (decision !== 'shell') return decision;
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  if (typeof onOpen === 'function') onOpen();
  return decision;
}

/**
 * Message IPC vers la coquille. Le portail ouvre la recherche unifiée sur `search-module`
 * (menu Fenêtre, même geste que ⌘K). La coquille navigateur (VM, fenêtre privée) n'a pas
 * ce menu : elle reçoit `command-palette` et focalise sa barre d'adresse.
 * @param {'portal' | 'browser-shell'} shellKind
 */
function commandPaletteMessage(shellKind) {
  if (shellKind === 'browser-shell') {
    return { channel: 'browser-tab-shortcut', payload: { tabId: '', action: 'command-palette' } };
  }
  return { channel: 'app-menu-command', payload: { command: 'search-module' } };
}

function commandPaletteShellKind({ privateWindow = false, vmMode = false } = {}) {
  return privateWindow || vmMode ? 'browser-shell' : 'portal';
}

module.exports = {
  resolveRelayedShellShortcut,
  resolveGuestCommandPalette,
  handleGuestCommandPaletteKey,
  commandPaletteMessage,
  commandPaletteShellKind,
};
