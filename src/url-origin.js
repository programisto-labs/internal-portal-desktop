'use strict';

/**
 * Origine d'une URL, lue dans le process principal.
 *
 * Node ne connaît pas les schémas qu'Electron déclare « standard » (`app://app.lascoapp.com`,
 * le front embarqué) : `new URL('app://app.lascoapp.com/x').origin` vaut la chaîne `"null"`.
 * Comparer cette valeur à `PORTAL_ORIGIN` refusait toute demande du front embarqué (menu
 * Fenêtre grisé, fenêtre privée, téléchargements, onglets détachés, icône de la barre des
 * menus, opérations sur l'ordinateur), et deux URL de schémas inconnus passaient pour la même
 * origine (`"null" === "null"`).
 *
 * Renvoie `protocole//hôte[:port]`, comme le navigateur, ou `null` sans hôte (`file:`, `data:`…).
 */
function urlOrigin(input) {
  let url;
  try {
    url = input instanceof URL ? input : new URL(String(input));
  } catch (_) {
    return null;
  }
  if (url.origin && url.origin !== 'null') return url.origin;
  if (!url.host) return null;
  return `${url.protocol}//${url.host}`;
}

/** Même origine, connue des deux côtés (jamais vrai pour deux origines absentes). */
function sameOrigin(a, b) {
  const left = urlOrigin(a);
  return left !== null && left === urlOrigin(b);
}

module.exports = { urlOrigin, sameOrigin };
