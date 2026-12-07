'use strict';

/** État chrome.sidePanel (docs/extensions.md) : options, comportement, layout. */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  createSidePanelState,
  computeSidePanelLayout,
  nextSidePanelToggle,
  DEFAULT_PANEL_WIDTH,
  MIN_PAGE_WIDTH,
} = require('../src/extensions/side-panel');

describe('sidePanel options', () => {
  it('prend le default_path du manifeste, sans écraser un setOptions ultérieur', () => {
    const state = createSidePanelState();
    assert.deepEqual(state.seedFromManifest('ext', { side_panel: { default_path: '/panel.html' } }), {
      path: 'panel.html',
      enabled: true,
    });
    state.setOptions('ext', { path: 'other.html' });
    state.seedFromManifest('ext', { side_panel: { default_path: '/panel.html' } });
    assert.equal(state.getOptions('ext').path, 'other.html');
  });

  it('fusionne options globales et par onglet', () => {
    const state = createSidePanelState();
    state.seedFromManifest('ext', { side_panel: { default_path: 'global.html' } });
    state.setOptions('ext', { tabId: 7, path: 'tab.html', enabled: true });
    state.setOptions('ext', { tabId: 8, enabled: false });
    assert.deepEqual(state.getOptions('ext'), { path: 'global.html', enabled: true });
    assert.deepEqual(state.getOptions('ext', { tabId: 7 }), { path: 'tab.html', enabled: true });
    assert.deepEqual(state.getOptions('ext', { tabId: 8 }), { path: 'global.html', enabled: false });
    assert.deepEqual(state.getOptions('ext', { tabId: 9 }), { path: 'global.html', enabled: true });
  });

  it('resolveForTab exige un chemin et respecte enabled', () => {
    const state = createSidePanelState();
    assert.equal(state.resolveForTab('ext').enabled, false);
    state.setOptions('ext', { path: 'a.html', enabled: true });
    assert.deepEqual(state.resolveForTab('ext', 1), {
      path: 'a.html',
      enabled: true,
      openPanelOnActionClick: false,
    });
    state.setOptions('ext', { tabId: 1, enabled: false });
    assert.equal(state.resolveForTab('ext', 1).enabled, false);
    assert.equal(state.resolveForTab('ext', 2).enabled, true);
  });

  it('setPanelBehavior / getPanelBehavior', () => {
    const state = createSidePanelState();
    assert.deepEqual(state.getPanelBehavior('ext'), { openPanelOnActionClick: false });
    assert.deepEqual(state.setPanelBehavior('ext', { openPanelOnActionClick: true }), {
      openPanelOnActionClick: true,
    });
    const resolved = state.resolveForTab('ext');
    assert.equal(resolved.openPanelOnActionClick, true);
  });

  it('panelUrl et getLayout', () => {
    const state = createSidePanelState();
    assert.equal(state.panelUrl('abc', '/x.html'), 'chrome-extension://abc/x.html');
    assert.equal(state.panelUrl('abc', null), null);
    assert.deepEqual(state.getLayout(), { side: 'right' });
  });

  it('removeExtension oublie l’état', () => {
    const state = createSidePanelState();
    state.setPanelBehavior('ext', { openPanelOnActionClick: true });
    state.setOptions('ext', { path: 'a.html' });
    state.removeExtension('ext');
    assert.deepEqual(state.getPanelBehavior('ext'), { openPanelOnActionClick: false });
    assert.deepEqual(state.getOptions('ext'), { path: null, enabled: true });
  });
});

describe('sidePanel layout et toggle', () => {
  it('découpe la page à gauche et le panneau à droite', () => {
    const { page, panel } = computeSidePanelLayout({ x: 10, y: 20, width: 1000, height: 600 });
    assert.deepEqual(page, { x: 10, y: 20, width: 1000 - DEFAULT_PANEL_WIDTH, height: 600 });
    assert.deepEqual(panel, { x: 10 + 1000 - DEFAULT_PANEL_WIDTH, y: 20, width: DEFAULT_PANEL_WIDTH, height: 600 });
  });

  it('réduit le panneau pour garder minPageWidth, ou le retire', () => {
    const tight = computeSidePanelLayout({ x: 0, y: 0, width: MIN_PAGE_WIDTH + 100, height: 400 });
    assert.equal(tight.page.width, MIN_PAGE_WIDTH);
    assert.equal(tight.panel.width, 100);
    const tooSmall = computeSidePanelLayout({ x: 0, y: 0, width: MIN_PAGE_WIDTH, height: 400 });
    assert.equal(tooSmall.panel, null);
    assert.equal(tooSmall.page.width, MIN_PAGE_WIDTH);
  });

  it('toggle : même extension ferme, une autre ouvre', () => {
    assert.equal(nextSidePanelToggle(null, 'a'), 'open');
    assert.equal(nextSidePanelToggle('a', 'a'), 'close');
    assert.equal(nextSidePanelToggle('a', 'b'), 'open');
  });
});
