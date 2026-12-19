const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveRelayedShellShortcut,
  resolveGuestCommandPalette,
  handleGuestCommandPaletteKey,
  commandPaletteMessage,
  commandPaletteShellKind,
} = require('../src/browser-tabs/shell-shortcuts');

const mac = (input) => resolveRelayedShellShortcut(input, true);
const win = (input) => resolveRelayedShellShortcut(input, false);

test('selects a tab by its physical digit (AZERTY)', () => {
  assert.equal(mac({ key: '&', code: 'Digit1', meta: true }), 'select-tab-1');
  assert.equal(mac({ key: '8', code: 'Digit8', meta: true }), 'select-tab-8');
  assert.equal(mac({ key: '9', code: 'Digit9', meta: true }), 'select-last-tab');
  assert.equal(win({ key: '2', code: 'Digit2', control: true }), 'select-tab-2');
  assert.equal(mac({ key: '1', code: 'Digit1', control: true }), null);
});

test('moves to the next and previous tab', () => {
  assert.equal(mac({ key: 'Tab', control: true }), 'next-tab');
  assert.equal(mac({ key: 'Tab', control: true, shift: true }), 'previous-tab');
  assert.equal(mac({ key: 'ArrowRight', meta: true, alt: true }), 'next-tab');
  assert.equal(mac({ key: 'ArrowLeft', meta: true, alt: true }), 'previous-tab');
  assert.equal(mac({ key: '}', code: 'BracketRight', meta: true, shift: true }), 'next-tab');
  assert.equal(win({ key: 'Tab', control: true }), 'next-tab');
});

test('opens an agent with ⌘⌥N on macOS and Ctrl+Shift+N elsewhere, never Ctrl+Alt (AltGr)', () => {
  assert.equal(mac({ key: '¡', code: 'Digit1', meta: true, alt: true }), 'agent-1');
  assert.equal(win({ key: '!', code: 'Digit1', control: true, shift: true }), 'agent-1');
  assert.equal(win({ key: '~', code: 'Digit2', control: true, alt: true }), null);
});

test('relays favourite, history and the shortcut list, leaves the rest', () => {
  assert.equal(mac({ key: 'd', meta: true }), 'toggle-favorite');
  assert.equal(mac({ key: 'y', meta: true }), 'open-history');
  assert.equal(mac({ key: '/', meta: true, shift: true }), 'show-shortcuts');
  assert.equal(mac({ key: 'r', meta: true }), null);
  assert.equal(mac({ key: 'f', meta: true }), null);
  assert.equal(mac({ key: 'w', meta: true }), null);
  assert.equal(mac({ key: 'd' }), null);
});

const portalUrl = (url) => typeof url === 'string' && url.startsWith('https://app.lascoapp.com');

test('⌘K from a web page opens the shell palette and is swallowed', () => {
  const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  const opened = [];
  const decision = handleGuestCommandPaletteKey(
    event,
    { type: 'keyDown', key: 'k', code: 'KeyK', meta: true },
    { isMac: true, url: 'https://github.com/programisto-labs/internal-portal-desktop', isPortalUrl: portalUrl },
    () => opened.push('palette'),
  );
  assert.equal(decision, 'shell');
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(opened, ['palette']);
});

test('Ctrl+K on Windows opens the shell palette; Ctrl+K on macOS does not', () => {
  const open = () => {};
  assert.equal(
    handleGuestCommandPaletteKey({ preventDefault() {} }, { type: 'keyDown', key: 'k', control: true }, { isMac: false, url: 'https://github.com/', isPortalUrl: portalUrl }, open),
    'shell',
  );
  const mac = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  assert.equal(
    handleGuestCommandPaletteKey(mac, { type: 'keyDown', key: 'k', code: 'KeyK', control: true }, { isMac: true, url: 'https://github.com/', isPortalUrl: portalUrl }, open),
    null,
  );
  assert.equal(mac.defaultPrevented, false);
});

test('⌘K inside a Lasco portal document is left to the portal, including its text editors', () => {
  const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  const opened = [];
  const decision = handleGuestCommandPaletteKey(
    event,
    { type: 'keyDown', key: 'K', code: 'KeyK', meta: true },
    { isMac: true, url: 'https://app.lascoapp.com/acme/workspace', isPortalUrl: portalUrl },
    () => opened.push('palette'),
  );
  assert.equal(decision, 'yield');
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(opened, []);
  assert.equal(
    resolveGuestCommandPalette(
      { type: 'keyDown', key: 'k', meta: true },
      { isMac: true, url: 'https://github.com/', isPortalUrl: portalUrl },
    ),
    'shell',
  );
});

test('⌘K ignores repeats, Shift and Alt, and picks the shell message', () => {
  const ctx = { isMac: true, url: 'https://example.com/', isPortalUrl: portalUrl };
  assert.equal(resolveGuestCommandPalette({ type: 'keyDown', key: 'k', meta: true, isAutoRepeat: true }, ctx), null);
  assert.equal(resolveGuestCommandPalette({ type: 'keyDown', key: 'k', meta: true, shift: true }, ctx), null);
  assert.equal(resolveGuestCommandPalette({ type: 'keyDown', key: 'k', meta: true, alt: true }, ctx), null);
  assert.equal(resolveGuestCommandPalette({ type: 'keyUp', key: 'k', meta: true }, ctx), null);
  // AZERTY : la touche physique K compte même si `key` n'est pas « k ».
  assert.equal(resolveGuestCommandPalette({ type: 'keyDown', key: 'Dead', code: 'KeyK', meta: true }, ctx), 'shell');
  assert.deepEqual(commandPaletteMessage('portal'), {
    channel: 'app-menu-command',
    payload: { command: 'search-module' },
  });
  assert.deepEqual(commandPaletteMessage('browser-shell'), {
    channel: 'browser-tab-shortcut',
    payload: { tabId: '', action: 'command-palette' },
  });
  assert.equal(commandPaletteShellKind({ vmMode: true }), 'browser-shell');
  assert.equal(commandPaletteShellKind({ privateWindow: true }), 'browser-shell');
  assert.equal(commandPaletteShellKind({}), 'portal');
});

test('relays the tab search (⌘⇧A / Ctrl+Shift+A), not ⌘A (select all)', () => {
  assert.equal(mac({ key: 'a', code: 'KeyA', meta: true, shift: true }), 'search-tabs');
  assert.equal(mac({ key: 'p', code: 'KeyP', meta: true, control: true }), 'picture-in-picture');
  assert.equal(win({ key: 'p', code: 'KeyP', control: true, alt: true }), 'picture-in-picture');
  assert.equal(mac({ key: 'p', code: 'KeyP', meta: true, shift: true }), null);
  assert.equal(mac({ key: 'p', code: 'KeyP', meta: true }), null);
  assert.equal(mac({ key: 'A', code: 'KeyA', meta: true, shift: true }), 'search-tabs');
  assert.equal(win({ key: 'A', code: 'KeyA', control: true, shift: true }), 'search-tabs');
  assert.equal(mac({ key: 'a', meta: true }), null);
  assert.equal(mac({ key: 'a', meta: true, shift: true, alt: true }), null);
  assert.equal(win({ key: 'a', meta: true, shift: true }), null);
});

test('relays side by side (⌘⇧\\) and the agent beside the page (⌘⇧E)', () => {
  assert.equal(mac({ key: '|', code: 'Backslash', meta: true, shift: true }), 'toggle-split');
  assert.equal(win({ key: '|', code: 'Backslash', control: true, shift: true }), 'toggle-split');
  assert.equal(mac({ key: 'E', code: 'KeyE', meta: true, shift: true }), 'agent-beside');
  assert.equal(win({ key: 'E', code: 'KeyE', control: true, shift: true }), 'agent-beside');
  assert.equal(mac({ key: 'e', code: 'KeyE', meta: true }), null);
});
