# Fenêtre d'appel du portail

Pendant un appel (avec un agent ou un membre), le portail peut sortir l'appel de la page dans une petite fenêtre
au-dessus des autres, comme Google Meet : bouton « Fenêtre flottante » de l'appel, ou chat masqué pendant
l'appel. Dans un navigateur, c'est Document Picture-in-Picture ; Electron ne l'a pas, Desktop ouvre donc une
fenêtre à lui.

## Contrat

- Pont : `lascoDesktop.callWindow = { supported: true, frameName: 'lasco-agent-call', isHostFocused(),
  onHostFocusChange(cb) }` (pages du portail, pas en mode VM). `isHostFocused()` et `onHostFocusChange` (`{ focused }`)
  suivent le focus de la fenêtre elle-même (événements `focus` / `blur` de la `BrowserWindow`) : un clic dans un
  onglet web (vue native) ne compte pas comme un départ.
- Le portail appelle `window.open('', frameName)` et dessine l'appel dans le document vide (même origine, même
  JavaScript : portail React, styles recopiés). Rien d'autre n'est chargé dans la fenêtre.
- Desktop (`src/agent-call/call-window.js`) n'autorise que ce nom de cadre sur `about:blank` ; tout autre
  `window.open` de la coquille suit le gestionnaire habituel.
- Ouverture : le portail l'ouvre quand l'appel quitte l'écran, comme Meet : colonne de l'appel masquée, ou fenêtre
  principale qui perd le focus (autre app, autre fenêtre) ; il la ferme au retour sur la colonne.
- macOS : type `panel` (masque « non-activating panel »), créée cachée puis montrée par `showInactive` : elle
  flotte sur tous les bureaux et au-dessus des apps en plein écran, et ni son ouverture ni un clic dessus
  n'activent Lasco (la fenêtre principale ne passe pas devant l'app utilisée).
- Fenêtre : sans cadre (la scène de l'appel sert de poignée : `-webkit-app-region: drag`), redimensionnable,
  toujours au premier plan (niveau `floating`, sur tous les bureaux et au-dessus d'une app en plein écran),
  360 × 560 en bas à droite de l'écran de la fenêtre principale, absente de la barre des tâches.
- Agrandir : un double clic sur le bandeau du haut (la zone `drag`) agrandit la fenêtre à la zone de travail de son
  écran, un second la remet à sa taille et sa place d'avant ; le bouton vert fait de même (macOS). C'est le geste
  natif du système (`maximizable: true`, réglage macOS « double-clic sur la barre de titre »), sans code côté
  Desktop ni côté portail : une zone `drag` ne reçoit pas les clics dans la page, le portail n'a pas de `dblclick`
  à écouter. Jamais de plein écran natif (`fullscreenable: false` : le bouton vert zoome) ; agrandie, la fenêtre
  reste un panneau flottant sur tous les bureaux et n'active pas Lasco. Windows : la zone `drag` vaut barre de
  titre, le double clic agrandit aussi ; Linux : selon le gestionnaire de fenêtres.
- Boutons de fenêtre (macOS) : à leur place par défaut, en haut à gauche (de 6 à 62 px). Le portail laisse 76 px
  (4.75rem) libres à gauche de son bandeau pour eux ; si leur position est un jour fixée (`trafficLightPosition`),
  elle doit rester dans cette marge.
- Le portail dessine à la taille de la fenêtre (`100%` de haut) : le contenu suit un redimensionnement ou un
  agrandissement, rien n'est coupé en bas.
- C'est une fenêtre de plus : la fenêtre principale ne change ni de taille, ni de place, ni d'espace, et Lasco
  reste dans le Dock (`setVisibleOnAllWorkspaces` avec `skipTransformProcessType` ; sans lui, Electron passe l'app
  en « accessoire » et macOS masque la fenêtre principale).
- Elle ne navigue jamais et n'ouvre aucune fenêtre ; elle se ferme avec la fenêtre principale. Le portail la ferme
  quand la colonne de l'appel se rouvre ou à la fin de l'appel.

- Fenêtre restée vide : si le portail n'y dessine rien (`[data-agent-call-pip-root]` vide, ou document vide), elle
  serait noire avec seulement ses boutons de fenêtre. Desktop la relève toutes les 2 s après 4 s de grâce et la
  ferme au troisième relevé vide de suite, ou dès que son rendu disparaît (`render-process-gone`). Le portail voit
  la fermeture (`closed`) et garde l'appel dans la page (`closeWhenEmpty`).

## Pendant un appel

`src/agent-call/portal-call-monitor.js`, relevé toutes les 3 s dans un monde isolé, seulement tant qu'un appel est
possible (micro ou caméra accordés à une page du portail, partage d'écran, fenêtre d'appel ouverte) :

- **Rythme** : appel en cours (piste vivante lue par un élément audio / vidéo, partage d'écran, ou fenêtre d'appel
  ouverte) → la fenêtre principale n'est pas ralentie (`setBackgroundThrottling(false)`, comme pendant un tour
  d'agent, docs/background.md). Ralentie, la page qui fait vivre l'appel et dessine la fenêtre d'appel n'avait plus
  qu'un minuteur par seconde quand Lasco était masqué ou recouvert, par exemple par l'app qu'on partage.
- **Partage d'écran** : de `onCaptureStarted` jusqu'à ce que la piste de partage (`getSettings().displaySurface`)
  disparaisse de la page deux relevés de suite, la fenêtre d'appel est exclue des captures
  (`setContentProtection(true)`). Partage jamais vu dans la page (aperçu masqué) : gardé tant que l'appel vit, au
  moins 15 s. Une fenêtre d'appel ouverte pendant un partage est protégée dès sa création.

Test : `scripts/test-agent-call-window.js`.

## Caméra et partage d'écran

La fenêtre d'appel est dans la session du portail (`persist:portal`) : caméra, micro (`docs/microphone.md`)
et partage d'écran (`docs/screen-sharing.md`, section « Portail ») y sont permis comme dans la fenêtre
principale. Son URL est `about:blank` : c'est l'origine du cadre (celle du portail qui l'a ouverte) qui décide.
