# Partage d'écran (onglets web et appels du portail)

Meet, Teams, Zoom web… : `navigator.mediaDevices.getDisplayMedia()` marche dans les onglets web de Lasco
Desktop, comme dans Chrome. Les appels entre membres du portail (LiveKit, `setScreenShareEnabled`) aussi :
voir « Portail » plus bas. Code : `src/browser-tabs/screen-share.js` (session),
`screen-share-rules.js` (règles pures), `screen-share-picker.*` (sélecteur de Lasco).

## Déroulé

1. **Autorisation** (Electron 45) : la demande arrive au gestionnaire des autorisations des sites sous
   `display-capture` (`site-permissions.js`). Comme Chrome, elle n'est jamais retenue : le choix de la
   source est le consentement, redemandé à chaque partage. Accordée pour toute page d'un site ; refusée
   sans site (page vide, détruite). Le réglage par défaut « Bloquer » de `display-capture` la refuse.
   Les cadres d'une autre origine doivent avoir `allow="display-capture"` (Permissions-Policy, vérifiée
   par Chromium).
2. **Source** (`session.setDisplayMediaRequestHandler`, jamais `useSystemPicker`) : sélecteur de Lasco
   sur toutes les plateformes, petite fenêtre modale au-dessus de la fenêtre qui demande (écrans et fenêtres
   avec miniature, « Partager » / « Annuler », Entrée, Échap, double-clic).
   - Plus le sélecteur du système sur macOS : il recouvrait toute la fenêtre de Lasco (« Share This Window /
     Share All Application Windows ») et le partage d'une fenêtre choisie n'aboutissait pas.
   - Jamais une fenêtre de Lasco dans la liste (fenêtre principale, fenêtre d'appel, fenêtres détachées :
     `getMediaSourceId()`, `shareableSources`) : partager la réunion la montrerait dans elle-même, à l'infini.
   - macOS sans l'autorisation « Enregistrement de l'écran » (`getMediaAccessStatus('screen')`) : bandeau
     qui l'explique et bouton « Ouvrir les Réglages Système » (Confidentialité et sécurité > Enregistrement de
     l'écran). La première lecture des sources fait poser la question par macOS ; l'autorisation vaut après
     une relance de Lasco.
3. **Réponse** : seulement une source proposée dans la fenêtre, relue au moment du partage (une fenêtre est
   retrouvée par son numéro, `window:<numéro>:…`, même si l'indice de fin a changé). Son de l'ordinateur :
   Windows seulement (`loopback`), si la page l'a demandé et que la case est cochée.

## Refusé sans sélecteur

- demande sans geste de la personne (`userGesture`), cadre détruit, page ni https ni locale ;
- une seule fenêtre de sélection à la fois : une nouvelle demande annule la précédente.

## Pendant le partage

L'onglet compte comme « en appel » (`mediaCapturingWebContents`) : jamais mis en veille, icône verte,
incrustation automatique comme un appel (`docs/picture-in-picture.md`).

## Portail (appels entre membres)

Session `persist:portal` : fenêtre principale et fenêtre d'appel (`docs/agent-call-window.md`, même session).
Même sélecteur et mêmes règles que les onglets web (`installScreenShare` dans `main.js`,
`installPortalScreenShare`), avec en plus :

- page du portail seulement (`isPortalNavigationUrl`) : autorisation `display-capture`
  (`media-permissions.js`) et choix de la source (`allowRequest`) ; tout autre site est refusé ;
- jamais depuis la fenêtre d'examen (`docs/exam-mode.md`) ;
- le sélecteur s'ouvre au-dessus de la fenêtre qui demande (la fenêtre d'appel flotte au-dessus de la
  fenêtre principale) ;
- pendant un partage, la fenêtre d'appel est exclue des captures (`setContentProtection(true)`), rendue à
  la fin du partage : partager l'écran qui la contient ne crée pas d'effet miroir. La fenêtre principale, elle,
  reste visible dans un partage de l'écran entier (comme Meet) ;
- pendant l'appel, la fenêtre principale n'est jamais ralentie, même masquée ou recouverte par l'app
  partagée (docs/agent-call-window.md, « Pendant un appel »).

Caméra et micro du portail : `docs/microphone.md`.

## Pas encore

- bloquer le partage d'écran pour un seul site (le magasin des autorisations ne retient que les
  permissions demandées) ;
- partager un onglet de Lasco (`chromeMediaSource: 'tab'`).
