'use strict';

/**
 * Aperçu d'un onglet au survol de la barre d'onglets (docs/tab-preview.md) : miniature de la page
 * et mémoire de son processus, comme la carte de survol de Chrome.
 *
 * La miniature est prise quand l'onglet est affiché (fin de chargement, pointeur qui arrive sur la
 * barre d'onglets) puis gardée : un onglet caché n'est plus rendu, il garde sa dernière image,
 * même en veille. Le cache ne vit qu'en mémoire du processus principal.
 */

/** Largeur des miniatures en pixels (2× la carte de 260 px du portail). */
const THUMBNAIL_WIDTH = 520;
const THUMBNAIL_JPEG_QUALITY = 72;
/** Miniatures gardées au plus (les plus anciennes partent). */
const THUMBNAIL_CACHE_MAX = 60;

/** Cache LRU des miniatures, par onglet. */
function createThumbnailCache({ max = THUMBNAIL_CACHE_MAX } = {}) {
  const entries = new Map();
  return {
    get(tabId) {
      const value = entries.get(tabId);
      if (!value) return null;
      entries.delete(tabId);
      entries.set(tabId, value);
      return value;
    },
    set(tabId, value) {
      if (typeof tabId !== 'string' || !tabId || !value) return;
      entries.delete(tabId);
      entries.set(tabId, value);
      while (entries.size > max) entries.delete(entries.keys().next().value);
    },
    delete(tabId) {
      entries.delete(tabId);
    },
    get size() {
      return entries.size;
    },
  };
}

/**
 * Mémoire du processus d'un onglet, en octets, lue dans `app.getAppMetrics()` (`workingSetSize` en
 * Ko). Un processus peut être partagé par plusieurs onglets du même site, comme dans Chrome.
 */
function processMemoryBytes(metrics, pid) {
  if (!Array.isArray(metrics) || !Number.isInteger(pid) || pid <= 0) return null;
  const proc = metrics.find((item) => item && item.pid === pid);
  const kb = proc && proc.memory ? Number(proc.memory.workingSetSize) : NaN;
  return Number.isFinite(kb) && kb > 0 ? Math.round(kb * 1024) : null;
}

/** Une miniature n'est gardée que pour l'adresse où elle a été prise. */
function thumbnailForUrl(thumbnail, url) {
  if (!thumbnail || typeof thumbnail.dataUrl !== 'string') return null;
  if (thumbnail.url && url && thumbnail.url !== url) return null;
  return {
    dataUrl: thumbnail.dataUrl,
    width: thumbnail.width,
    height: thumbnail.height,
    capturedAt: thumbnail.capturedAt,
  };
}

module.exports = {
  THUMBNAIL_WIDTH,
  THUMBNAIL_JPEG_QUALITY,
  THUMBNAIL_CACHE_MAX,
  createThumbnailCache,
  processMemoryBytes,
  thumbnailForUrl,
};
