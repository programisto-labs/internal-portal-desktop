'use strict';

/**
 * Règles du bloqueur propres à Lasco (docs/adblock.md, « Règles de Lasco »), au format EasyList,
 * compilées avec les autres listes. Pour un site que les listes publiques ne couvrent pas encore.
 * Une règle par site, toujours limitée à son domaine (`site.fr##…`) : jamais de règle générique.
 * Changer ces règles : augmenter `FILTER_LIST_REVISION` (adblock.js) pour recompiler les caches.
 */

const LASCO_FILTERS = [
  '! Leboncoin : quand il repère un bloqueur, Leboncoin affiche un second inventaire',
  '! (unités « LBC_Web_Adblock ») servi par des domaines de contournement.',
  'leboncoin.fr##.liberty-filled',
  'leboncoin.fr##.teal-apn',
  'leboncoin.fr##[id^="google_ads_iframe_"]',
  'leboncoin.fr###lht-space-ad',
  'leboncoin.fr##.googleafs',
  '||fsta.leboncoin.info^$third-party',
].join('\n');

module.exports = { LASCO_FILTERS };
