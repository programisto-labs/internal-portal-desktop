'use strict';

/**
 * Worker du bloqueur (docs/adblock.md) : télécharge les listes et compile le moteur Ghostery
 * avant de renvoyer sa forme sérialisée au processus principal.
 * Le parsage prend une à deux secondes : hors du processus principal, la fenêtre ne gèle jamais.
 */

const { parentPort } = require('worker_threads');
const { FiltersEngine, adsAndTrackingLists } = require('@ghostery/adblocker');

const LISTE_FR_URL = 'https://easylist-downloads.adblockplus.org/liste_fr.txt';

async function fetchFilterAsset(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response;
}

async function compile() {
  const engine = await FiltersEngine.fromLists(fetchFilterAsset, [...adsAndTrackingLists, LISTE_FR_URL], {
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
