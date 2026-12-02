'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseKeyCombo,
  nextZoomFactor,
  isCurrentTabView,
  isBlankDownloadTab,
  buildChromiumUserAgent,
  buildAcceptLanguages,
  shouldFocusShownTab,
} = require('../src/browser-tabs/manager');
const { buildPageAgentScript } = require('../src/browser-tabs/agent-dom');

describe('desktop browser manager helpers', () => {
  it('parses agent key combos', () => {
    assert.deepEqual(parseKeyCombo('Enter'), { keyCode: 'Enter', modifiers: [] });
    assert.deepEqual(parseKeyCombo('ArrowDown'), { keyCode: 'Down', modifiers: [] });
    assert.deepEqual(parseKeyCombo('Control+Shift+k'), { keyCode: 'k', modifiers: ['control', 'shift'] });
    assert.equal(parseKeyCombo('Hyper+x'), null);
    assert.equal(parseKeyCombo('NotAKey'), null);
    assert.equal(parseKeyCombo(''), null);
  });

  it('ignores the late destroy of a view replaced by create on the same tab id', () => {
    const oldView = {};
    const newView = {};
    const tabs = new Map([['tab-1', { view: newView }]]);
    assert.equal(isCurrentTabView(tabs, 'tab-1', oldView), false);
    assert.equal(isCurrentTabView(tabs, 'tab-1', newView), true);
    assert.equal(isCurrentTabView(tabs, 'tab-2', newView), false);
  });

  it('walks the Chrome zoom ladder', () => {
    assert.equal(nextZoomFactor(1, 'in'), 1.1);
    assert.equal(nextZoomFactor(1, 'out'), 0.9);
    assert.equal(nextZoomFactor(5, 'in'), 5);
    assert.equal(nextZoomFactor(0.25, 'out'), 0.25);
    assert.equal(nextZoomFactor(1.75, 'reset'), 1);
    assert.equal(nextZoomFactor(1.05, 'in'), 1.1);
  });

  it('sends the same reduced user agent as Chrome for the engine version', () => {
    assert.equal(
      buildChromiumUserAgent('darwin', '130.0.6723.191'),
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    );
    assert.match(buildChromiumUserAgent('win32', '146.0.1.2'), /\(Windows NT 10\.0; Win64; x64\).*Chrome\/146\.0\.0\.0/);
    assert.doesNotMatch(buildChromiumUserAgent(), /Electron|Lasco/i);
  });

  it('builds Accept-Language from the system languages', () => {
    assert.equal(buildAcceptLanguages(['fr-FR', 'en-US', 'fr-FR']), 'fr-FR,en-US');
    assert.equal(buildAcceptLanguages([]), 'fr-FR,fr,en-US,en');
  });

  it('serializes the page agent runtime as a self-invoking script', () => {
    const script = buildPageAgentScript({ op: 'snapshot', maxText: 10 });
    assert.match(script, /^\(function pageAgentRuntime\(command\)/);
    assert.match(script, /\{"op":"snapshot","maxText":10\}\)$/);
    assert.doesNotThrow(() => new Function(script));
  });
});

describe('tab opened only for a download', () => {
  it('is closed when it never showed a page', () => {
    assert.equal(isBlankDownloadTab({ url: '', canGoBack: false }), true);
    assert.equal(isBlankDownloadTab({ url: 'about:blank', canGoBack: false }), true);
  });
  it('stays when a page is shown or there is a page behind', () => {
    assert.equal(isBlankDownloadTab({ url: 'https://example.com/', canGoBack: false }), false);
    assert.equal(isBlankDownloadTab({ url: 'about:blank', canGoBack: true }), false);
  });
});

describe('focus de la page à la sélection d’un onglet web', () => {
  const base = { shown: true, overlayActive: false, windowFocused: true, agentControlled: false };

  it('prend le focus, comme Chrome (sinon la page peut rester « hidden » : Cloudflare redemande la vérification)', () => {
    assert.equal(shouldFocusShownTab(base), true);
  });

  it('jamais pour un onglet caché, sous un menu, dans une fenêtre inactive ou piloté par un agent', () => {
    assert.equal(shouldFocusShownTab({ ...base, shown: false }), false);
    assert.equal(shouldFocusShownTab({ ...base, overlayActive: true }), false);
    assert.equal(shouldFocusShownTab({ ...base, windowFocused: false }), false);
    assert.equal(shouldFocusShownTab({ ...base, agentControlled: true }), false);
  });

  it('branché sur la sélection', () => {
    const source = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'browser-tabs', 'manager.js'), 'utf8');
    assert.match(source, /notifyExtensions\('onTabSelected', shown\.view\.webContents\);\n    focusShownTab\(tabId\);/);
  });
});
