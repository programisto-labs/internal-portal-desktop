# Historique d'un onglet web (clic droit sur Précédent / Suivant)

Comme Chrome : un clic droit (ou un appui long) sur Précédent ou Suivant de la barre du portail
affiche les pages de l'onglet, et un clic y va directement. Le menu est dessiné par le portail ;
Desktop donne l'historique et y navigue.

## Pont `lascoDesktop.browserTabs`

- `getHistory({ tabId })` → `{ ok, index, entries: [{ url, title, offset }] }`.
  - `entries` : pages de l'onglet, dans l'ordre, sans les pages hors web (`about:blank` de départ).
  - `index` : position de la page affichée dans `entries`.
  - `offset` : écart avec la page affichée (`-1` = précédente), à passer à `goToOffset`.
  - Onglet en veille : historique gardé à la mise en veille (`tab-sleep.md`).
- `goToOffset({ tabId, offset })` → `{ ok }` : `navigationHistory.goToOffset`. Onglet en veille :
  rouvert directement sur la page voulue. Écart hors de l'historique : `{ ok: false, error: 'out-of-range' }`.

Ancien Desktop sans ces fonctions : le portail n'affiche pas le menu pour les pages web.
