'use strict';

/**
 * Listes du bloqueur (docs/adblock.md, « Listes »).
 *
 * - EasyList, EasyPrivacy, Peter Lowe : copie de Ghostery (`adsAndTrackingLists`).
 * - Listes uBlock Origin : téléchargées chez uBlock (`ublockorigin.github.io`), à jour, avec les
 *   listes annuelles récentes (`filters-2025.txt`…) que la copie de Ghostery n'a pas. Repli sur la
 *   copie de Ghostery si uBlock ne répond pas.
 * - Liste FR (EasyList), et les règles de Lasco (`adblock-lasco-filters.js`), sans réseau.
 */

const { LASCO_FILTERS } = require('./adblock-lasco-filters');

const UBO_BASE = 'https://ublockorigin.github.io/uAssets/filters/';
const LISTE_FR_URL = 'https://easylist-downloads.adblockplus.org/liste_fr.txt';
/** Adresse fictive : servie par `createFilterFetch` depuis `adblock-lasco-filters.js`. */
const LASCO_FILTERS_URL = 'lasco:adblock-filters';
/** Première liste annuelle de uBlock absente de la copie de Ghostery. */
const FIRST_UBO_YEAR_LIST = 2025;

function isUboMirror(url) {
  return /\/assets\/ublock-origin\/[^/]+\.txt$/.test(url);
}

/**
 * Listes à compiler et leurs replis.
 * @param {string[]} ghosteryLists `adsAndTrackingLists` de `@ghostery/adblocker`
 * @param {Date} [now]
 * @returns {{ urls: string[], fallbacks: Map<string, string>, optional: Set<string> }}
 */
function buildFilterLists(ghosteryLists, now = new Date()) {
  const urls = [];
  const fallbacks = new Map();
  const optional = new Set();
  for (const url of ghosteryLists) {
    if (!isUboMirror(url)) {
      urls.push(url);
      continue;
    }
    const upstream = UBO_BASE + url.split('/').pop();
    urls.push(upstream);
    fallbacks.set(upstream, url);
  }
  // Une liste annuelle n'existe qu'une fois l'année commencée chez uBlock : absente, elle est ignorée.
  for (let year = FIRST_UBO_YEAR_LIST; year <= now.getFullYear(); year += 1) {
    const url = `${UBO_BASE}filters-${year}.txt`;
    if (urls.includes(url)) continue;
    urls.push(url);
    optional.add(url);
  }
  urls.push(LISTE_FR_URL, LASCO_FILTERS_URL);
  return { urls, fallbacks, optional };
}

/**
 * `fetch` passé à `FiltersEngine.fromLists` : règles de Lasco sans réseau, repli sur la copie de
 * Ghostery, liste annuelle absente = vide. Toute autre erreur fait échouer la compilation
 * (le moteur déjà en cache reste en place).
 */
function createFilterFetch({ fetchImpl, fallbacks = new Map(), optional = new Set() }) {
  async function get(url) {
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response;
  }
  return async function fetchFilterAsset(url) {
    if (url === LASCO_FILTERS_URL) return new Response(LASCO_FILTERS);
    try {
      return await get(url);
    } catch (error) {
      if (optional.has(url)) return new Response('');
      const fallback = fallbacks.get(url);
      if (!fallback) throw error;
      return get(fallback);
    }
  };
}

module.exports = {
  UBO_BASE,
  LISTE_FR_URL,
  LASCO_FILTERS_URL,
  buildFilterLists,
  createFilterFetch,
};
