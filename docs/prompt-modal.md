# Questions de Lasco (modale dessinée par Desktop)

Les questions que Lasco pose (autorisations des sites, opérations sur cet ordinateur, applications
externes, extensions, effacement des données, page qui ne répond pas, mise à jour de sécurité) ne
passent plus par la boîte native du système : elles s'affichent dans une modale de Lasco, dans le
style de « À propos » (`src/prompt-modal/`).

- `showLascoPrompt(win?, options)` remplace `dialog.showMessageBox` : mêmes options (`message`,
  `detail`, `buttons`, `defaultId`, `cancelId`, `checkboxLabel`, `checkboxChecked`, `signal`), même
  réponse (`{ response, checkboxChecked }`).
- Options en plus : `primaryId` (bouton plein), `destructiveId` (bouton rouge), `site` (hôte en
  pastille), `icon` (pictogramme sur l'icône de Lasco : `location`, `camera`, `microphone`,
  `notifications`, `files`, `terminal`, `code`, `app`, `extension`, `trash`…). Le dialogue natif les ignore.
- Vue `file:` posée au-dessus de la fenêtre (onglets web compris), sans accès pour le portail ni les
  pages ; le main ne prend une réponse que de la vue de la question (cadre principal, `file:`).
  Textes posés en `textContent`.
- Boutons actifs 300 ms après l'apparition (un clic provoqué par la page au bon moment n'est pas une
  réponse). Échap = `cancelId` ; un clic à côté ne répond pas. Une question à la fois par fenêtre.
- Fenêtre absente, cachée ou réduite : boîte native (une modale invisible ne serait jamais vue).
  `signal` interrompu ou fenêtre fermée : `cancelId`.
- Restent natives : accès du système au micro et à la caméra (macOS), sélecteurs de fichiers, mode examen.
- Test : `scripts/test-prompt-modal.js`.
