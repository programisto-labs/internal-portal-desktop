'use strict';

/**
 * Sélection d'onglet relayée par les extensions : la bibliothèque rappelle `selectTab` à chaque changement
 * d'onglet actif, même quand c'est Lasco qui le lui annonce. Ces échos ne doivent jamais revenir au portail
 * (boucle de sélection, onglet Stripe qui clignotait), alors qu'une demande d'extension, si.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createSelectionEchoGuard } = require('../src/extensions/wiring');

/** Comme `electron-chrome-extensions` 4.10 : `setActiveTab` rappelle `impl.selectTab` quand l'actif change. */
function fakeLibrary(impl) {
  let active = null;
  const setActiveTab = (tab) => {
    if (active === tab) return;
    active = tab;
    impl.selectTab(tab);
  };
  return {
    addTab: (tab) => setActiveTab(tab),
    selectTab: (tab) => setActiveTab(tab),
    /** `chrome.tabs.update(tab, { active: true })` d'une extension. */
    extensionActivates: (tab) => setActiveTab(tab),
  };
}

/** Lasco (gestionnaire d'onglets + portail) : chaque demande d'activation relayée revient en `select`. */
function simulate({ guarded }) {
  const guard = createSelectionEchoGuard();
  const queue = [];
  const relayed = [];
  const lib = fakeLibrary({
    selectTab: (tab) => {
      if (guarded && guard.echoing) return;
      relayed.push(tab);
      queue.push(tab); // le portail reçoit `tab-window-tab-action` plus tard
    },
  });
  const select = (tab) => (guarded ? guard.fromLasco(() => lib.selectTab(tab)) : lib.selectTab(tab));
  const drain = (max = 50) => {
    let steps = 0;
    while (queue.length && steps < max) {
      select(queue.shift());
      steps += 1;
    }
    return steps;
  };
  return { guard, lib, select, drain, relayed, queue };
}

describe('écho de sélection des extensions', () => {
  it('sans garde : deux sélections rapprochées se renvoient leurs échos sans fin', () => {
    const run = simulate({ guarded: false });
    run.select('stripe');
    run.select('github');
    assert.equal(run.drain(50), 50);
    assert.ok(run.queue.length > 0);
  });

  it('avec garde : aucune sélection de Lasco ne revient au portail', () => {
    const run = simulate({ guarded: true });
    run.select('stripe');
    run.select('github');
    run.select('stripe');
    assert.equal(run.drain(), 0);
    assert.deepEqual(run.relayed, []);
  });

  it('un onglet créé (en arrière-plan) ne demande pas à passer au premier plan', () => {
    const run = simulate({ guarded: true });
    run.guard.fromLasco(() => run.lib.addTab('background'));
    assert.deepEqual(run.relayed, []);
  });

  it("une extension qui active un onglet est relayée, une fois", () => {
    const run = simulate({ guarded: true });
    run.select('github');
    run.lib.extensionActivates('stripe');
    assert.deepEqual(run.relayed, ['stripe']);
    assert.equal(run.drain(), 1);
    assert.deepEqual(run.relayed, ['stripe']);
  });

  it('la garde se referme même si la bibliothèque lève', () => {
    const guard = createSelectionEchoGuard();
    assert.throws(() => guard.fromLasco(() => { throw new Error('boom'); }));
    assert.equal(guard.echoing, false);
  });
});
