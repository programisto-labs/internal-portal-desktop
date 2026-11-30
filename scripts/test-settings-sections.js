'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'src', 'settings');
const html = fs.readFileSync(path.join(root, 'settings.html'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'settings-preload.js'), 'utf8');
const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

function quoted(source, name) {
  const match = source.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]`));
  assert.ok(match, name);
  return [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
}

/** Same decision as showSection: an unknown id stays on Général, adblock does not. */
function resolveSection(sections, name, agents) {
  const wanted = sections.includes(name) ? name : 'general';
  if (!agents && ['computer', 'permissions', 'journal'].includes(wanted)) return 'general';
  return wanted;
}

describe('Réglages sidebar', () => {
  const sections = quoted(preload, 'SECTIONS');
  const buttons = [...html.matchAll(/<button[^>]*data-section="([^"]+)"/g)].map((item) => item[1]);
  const panels = [...html.matchAll(/data-panel="([^"]+)"/g)].map((item) => item[1]);

  it('switches the panel for every sidebar item, including Bloqueur de pubs', () => {
    assert.ok(buttons.includes('adblock'));
    assert.ok(html.includes('Bloqueur de pubs'));
    assert.match(preload, /adblock: 'Bloqueur de pubs'/);
    assert.match(preload, /SECTIONS\.includes\(name\)/);
    const hidden = new Map(panels.map((name) => [name, name !== 'general']));
    for (const name of buttons) {
      assert.ok(sections.includes(name), `${name} is missing from SECTIONS`);
      assert.ok(panels.includes(name), `${name} has no panel`);
      const current = resolveSection(sections, name, true);
      assert.equal(current, name);
      for (const panel of panels) hidden.set(panel, panel !== current);
      assert.equal(hidden.get(name), false);
      assert.equal(hidden.get('general'), name === 'general' ? false : true);
    }
    // The bug: adblock was painted but showSection fell back to Général.
    assert.equal(resolveSection(sections.filter((name) => name !== 'adblock'), 'adblock', true), 'general');
    assert.equal(resolveSection(sections, 'adblock', true), 'adblock');
  });

  it('offers browser import from Réglages, not only from a menu', () => {
    assert.match(html, /id="browserImport"/);
    assert.match(html, /Importer depuis un autre navigateur/);
    assert.match(preload, /settings-modal-open-browser-import/);
    assert.match(main, /browser-import-open/);
  });
});
