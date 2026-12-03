# Aperçu des onglets au survol

Au survol d'un onglet de la barre, le portail affiche une carte comme Chrome : titre, site, miniature de
la page et mémoire utilisée. Le portail dessine la carte ; Desktop fournit la miniature et la mémoire des
onglets web.

## Pont

`lascoDesktop.browserTabs.preview({ tabId, refresh? })` →

```js
{
  ok: true,
  tabId,
  thumbnail: { dataUrl, width, height, capturedAt } | null, // JPEG, 520 px de large au plus
  memoryBytes: number | null, // processus de l'onglet (peut être partagé par d'autres onglets du site)
  sleeping: boolean, // onglet en veille : dernière miniature, pas de mémoire
}
```

- `refresh: true` : nouvelle miniature de l'onglet affiché. Le portail la demande quand le pointeur arrive
  sur la barre d'onglets, juste avant que la personne en choisisse un autre.
- Onglet inconnu : `{ ok: false, error: 'unknown-tab' }`. Ancien Desktop : pas de `preview`, la carte n'a
  ni miniature ni mémoire.

Pages du portail : `lascoDesktop.browserTabs.screenshots.previewPortal({ rect })` →
`{ ok, thumbnail }`, partie de la fenêtre où la page est affichée (même cadre que `capturePortal`), rendue
à la page sans être enregistrée. Le portail garde ces miniatures en mémoire, par onglet.

## Miniatures

- Un onglet caché n'est plus rendu : sa miniature est prise quand il est affiché, 900 ms après l'avoir
  choisi et après chaque fin de chargement, puis gardée, même pendant la veille.
- Une miniature ne vaut que pour l'adresse où elle a été prise (une autre adresse : pas de miniature).
- En mémoire du processus principal seulement, 60 au plus (les plus anciennes partent), oubliée à la
  fermeture de l'onglet. Jamais écrite sur le disque, jamais envoyée ailleurs qu'à la fenêtre du portail.
- Fenêtre de navigation privée : pas de portail, donc pas d'aperçu.

Code : `src/browser-tabs/tab-preview.js` (pur, `scripts/test-tab-preview.js`), `preview` de
`src/browser-tabs/manager.js`.

## Incruster l'onglet

⌃⌘P (macOS) / Ctrl+Alt+P est relayé au portail depuis une page web (`picture-in-picture`,
`src/browser-tabs/shell-shortcuts.js`) : le portail incruste l'onglet actif, comme le menu ☰ et le clic
droit sur l'onglet (docs/picture-in-picture.md). Pas ⌘⇧P, palette de commandes de vscode.dev et github.dev.
