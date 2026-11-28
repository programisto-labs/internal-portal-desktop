# Partage d'écran des onglets web

Meet, Teams, Zoom web… : `navigator.mediaDevices.getDisplayMedia()` marche dans les onglets web de Lasco
Desktop, comme dans Chrome. Code : `src/browser-tabs/screen-share.js` (session),
`screen-share-rules.js` (règles pures), `screen-share-picker.*` (sélecteur de Lasco).

## Déroulé

1. **Autorisation** (Electron 45) : la demande arrive au gestionnaire des autorisations des sites sous
   `display-capture` (`site-permissions.js`). Comme Chrome, elle n'est jamais retenue : le choix de la
   source est le consentement, redemandé à chaque partage. Accordée pour toute page d'un site ; refusée
   sans site (page vide, détruite). Le réglage par défaut « Bloquer » de `display-capture` la refuse.
   Les cadres d'une autre origine doivent avoir `allow="display-capture"` (Permissions-Policy, vérifiée
   par Chromium).
2. **Source** (`session.setDisplayMediaRequestHandler`) :
   - macOS 15 et suivants : sélecteur du système (`useSystemPicker`, ScreenCaptureKit), sans
     l'autorisation « Enregistrement de l'écran » ;
   - Windows, Linux, macOS plus ancien : sélecteur de Lasco, fenêtre locale modale (écrans et fenêtres
     avec miniature, « Partager » / « Annuler », Entrée, Échap, double-clic). Sur macOS ancien sans
     l'autorisation « Enregistrement de l'écran », il le dit et ouvre les Réglages Système.
3. **Réponse** : seulement une source proposée dans la fenêtre, relue au moment du partage. Son de
   l'ordinateur : Windows seulement (`loopback`), si la page l'a demandé et que la case est cochée.

## Refusé sans sélecteur

- demande sans geste de la personne (`userGesture`), cadre détruit, page ni https ni locale ;
- une seule fenêtre de sélection à la fois : une nouvelle demande annule la précédente.

## Pendant le partage

L'onglet compte comme « en appel » (`mediaCapturingWebContents`) : jamais mis en veille, icône verte,
incrustation automatique comme un appel (`docs/picture-in-picture.md`).

## Pas encore

- bloquer le partage d'écran pour un seul site (le magasin des autorisations ne retient que les
  permissions demandées) ;
- partager un onglet de Lasco (`chromeMediaSource: 'tab'`).
