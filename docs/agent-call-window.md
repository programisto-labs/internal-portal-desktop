# Fenêtre d'appel du portail

Pendant un appel (avec un agent ou un membre), le portail peut sortir l'appel de la page dans une petite fenêtre
au-dessus des autres, comme Google Meet : bouton « Fenêtre flottante » de l'appel, ou chat masqué pendant
l'appel. Dans un navigateur, c'est Document Picture-in-Picture ; Electron ne l'a pas, Desktop ouvre donc une
fenêtre à lui.

## Contrat

- Pont : `lascoDesktop.callWindow = { supported: true, frameName: 'lasco-agent-call' }` (pages du portail, pas en
  mode VM).
- Le portail appelle `window.open('', frameName)` et dessine l'appel dans le document vide (même origine, même
  JavaScript : portail React, styles recopiés). Rien d'autre n'est chargé dans la fenêtre.
- Desktop (`src/agent-call/call-window.js`) n'autorise que ce nom de cadre sur `about:blank` ; tout autre
  `window.open` de la coquille suit le gestionnaire habituel.
- Fenêtre : sans cadre (la scène de l'appel sert de poignée : `-webkit-app-region: drag`), redimensionnable,
  toujours au premier plan (niveau `floating`, sur tous les bureaux et au-dessus d'une app en plein écran),
  360 × 560 en bas à droite de l'écran de la fenêtre principale, absente de la barre des tâches.
- Elle ne navigue jamais et n'ouvre aucune fenêtre ; elle se ferme avec la fenêtre principale. Le portail la ferme
  quand la colonne de l'appel se rouvre ou à la fin de l'appel.

Test : `scripts/test-agent-call-window.js`.
