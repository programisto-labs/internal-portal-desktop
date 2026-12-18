'use strict';

/**
 * Worker du bloqueur (docs/adblock.md) : télécharge les listes et compile le moteur Ghostery
 * avant de renvoyer sa forme sérialisée au processus principal.
 * Le parsage prend une à deux secondes : hors du processus principal, la fenêtre ne gèle jamais.
 */

const { parentPort } = require('worker_threads');
const { FiltersEngine, adsAndTrackingLists } = require('@ghostery/adblocker');
const { buildFilterLists, createFilterFetch } = require('./adblock-lists');

async function compile() {
  const { urls, fallbacks, optional } = buildFilterLists(adsAndTrackingLists);
  const fetchFilterAsset = createFilterFetch({ fetchImpl: fetch, fallbacks, optional });
  const engine = await FiltersEngine.fromLists(fetchFilterAsset, urls, {
    loadNetworkFilters: true,
    loadCosmeticFilters: true,
    enableMutationObserver: true,
  });
  return engine.serialize();
}

compile().then(
  (bytes) => {
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    parentPort.postMessage({ ok: true, bytes: buffer }, [buffer]);
  },
  (error) => parentPort.postMessage({ ok: false, error: String((error && error.message) || error) }),
);
