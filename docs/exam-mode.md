# Mode examen sécurisé

Quand une épreuve exige « Lasco Desktop sécurisé », le portail demande à Desktop d'ouvrir une fenêtre d'examen à part : plein écran, verrouillée, sans rien d'autre de Lasco autour. Le serveur n'accepte les requêtes de l'épreuve qu'avec un jeton obtenu en prouvant que la page tourne dans cette fenêtre.

## Pont du portail (`window.lascoDesktop.examMode`)

Exposé aux fenêtres du portail (principale ou détachée), à l'origine du portail. Pas en mode VM (`--vm`), pas dans une fenêtre privée (autre preload). Le processus principal revérifie l'appel : cadre principal d'une fenêtre du portail, origine du portail.

- `available: boolean` : vrai seulement si cette version de Lasco a une clé d'attestation (voir « Clé ») et n'est pas en mode VM.
- `start({ url, challenge, title }) => Promise<{ ok: true } | { ok: false, error: 'busy' | 'invalid-url' | 'unavailable' }>`
  - `url` : adresse absolue, même origine que le portail, chemin qui contient `/dashboard/mes-epreuves/`, paramètre `lascoExam=1`. Sinon `invalid-url`.
  - `challenge` : défi du serveur, 64 caractères hexadécimaux minuscules (`/^[0-9a-f]{64}$/`). Sinon `invalid-url`.
  - `title` : titre de la fenêtre (120 caractères au plus, caractères de contrôle retirés).
  - Une seule épreuve à la fois : si une fenêtre d'examen est ouverte, elle revient devant et l'appel répond `busy`.
  - `unavailable` : pas de clé, mode VM, ou appel venu d'ailleurs que le portail.

Le portail affiche l'épreuve sans sa coquille quand l'adresse porte `?lascoExam=1` ; Desktop ne touche pas au paramètre (rechargements et navigations dans le préfixe autorisé le gardent).

## Pont de la fenêtre d'examen (`src/exam-window/exam-preload.js`)

Seul exposé : `window.lascoDesktop = { examMode: { active: true, platform, version, getAttestation, onIncident, finish } }`. Aucun autre pont.

- `getAttestation() => Promise<{ challenge, proof, version, platform }>` : `proof` = HMAC-SHA256(clé, `lasco-exam-v1:<challenge>`) en hexadécimal minuscule, calculé dans le processus principal (la clé n'entre jamais dans la page). `version` = version de Lasco, `platform` = `process.platform`. Le défi est celui donné à `start`.
  - Ajout au contrat : `getAttestation({ challenge })` atteste un défi neuf demandé au serveur par la page (après un rechargement, par exemple).
  - Chaque défi n'est attesté qu'une fois par fenêtre (le serveur l'impose aussi). Une deuxième demande est rejetée (`challenge-used`), un défi mal formé aussi (`invalid-challenge`).
- `onIncident(cb) => unsubscribe` : `cb({ type, at })`, `at` en ISO 8601.
  - `blur` : la fenêtre perd le focus ;
  - `return` : elle le reprend (seulement après une sortie) ;
  - `hidden` : réduite, masquée ou sortie du plein écran (elle repasse aussitôt en kiosque, devant).
  - Rien pendant la confirmation de fermeture affichée par Desktop.
- `finish() => Promise<void>` : épreuve rendue, la fenêtre se ferme sans confirmation.

Ces appels ne sont acceptés que du cadre principal de la fenêtre d'examen.

## La fenêtre

- Mode kiosque, plein écran, sans cadre, au-dessus de tout (`setAlwaysOnTop(true, 'screen-saver')`), visible sur tous les bureaux (`setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`), protégée des captures (`setContentProtection(true)`).
- Session du portail (`persist:portal`) : la personne reste connectée, comme dans une fenêtre détachée. `contextIsolation`, `sandbox`, pas de Node, outils de développement coupés (`devTools: false`), correcteur orthographique comme le portail (réglage par défaut).
- Jamais dans `portalWindows` : aucun pont du portail (opérations sur l'ordinateur, Lasco Code, harnais, mots de passe, saisie automatique, téléchargements, Coffre, My Drive, icône de la barre des menus, notifications, fenêtres détachées, onglets, agents) ne l'accepte. Comme elle partage la session et l'origine du portail, la barrière IPC (`src/security/ipc-gate.js`, `restrictWebContents`) ne lui ouvre que `exam-mode-attest` et `exam-mode-finish`.
- Raccourcis des outils de développement bloqués : F12, ⌘⌥I / ⌘⌥J / ⌘⌥C / ⌘⌥U, Ctrl+Maj+I / J / C, Ctrl+U. Le zoom de la page reste. Le rechargement (⌘R, F5) reste aussi : la page enregistre la copie au fil de l'eau, et l'adresse rechargée est dans le préfixe autorisé.
- Aucune fenêtre ouverte par la page (`setWindowOpenHandler` → `deny`), aucun téléchargement (annulé).
- Presse-papiers vidé à l'ouverture et à la fermeture.

## Navigation

Seul le cadre principal est contrôlé (`will-navigate` et `will-redirect`). Les sous-cadres de la page (sujet affiché dans une iframe) ne le sont pas. Autorisé :

- même origine que le portail, chemin qui commence par le chemin de l'épreuve jusqu'à `/dashboard/mes-epreuves/` compris (les épreuves de la même entité) ;
- même origine, pages de connexion du portail, pour se reconnecter si la session a expiré : `/login`, `/login/azure-callback`, `/callback`, `/auth/callback`, `/auth/microsoft-callback`, `/<espace>/login`, `/<espace>/callback`, `/<espace>/workspace/login`, `/<espace>/<entité>/login`, `/<espace>/<entité>/login/microsoft-callback` ;
- fournisseurs de connexion et autorisation de l'API, mêmes règles que la fenêtre principale (Microsoft, Google, `api.*`) ; avec le front embarqué, le retour de Microsoft est rechargé sur `app://`, comme dans la fenêtre principale.

Tout le reste est bloqué sans rien signaler (journal `[exam-mode] navigation bloquée`). `/logout` aussi.

## Pendant l'épreuve

- Les autres fenêtres de Lasco (principale, détachées, privées, Réglages, À propos) sont masquées ; celles qui étaient visibles reviennent à la fermeture. Une fenêtre de Lasco qui prend le focus pendant l'épreuve (icône du Dock, de la barre des menus, notification, lien ouvert avec Lasco) est masquée et l'épreuve revient devant. `showMainWindow` ne montre rien et redonne le focus à l'épreuve.
- Menu de l'app réduit : « Quitter » (⌘Q / Ctrl+Q, même confirmation que la fermeture) et Édition (annuler, rétablir, couper, copier, coller, tout sélectionner). Ni nouvel onglet, ni nouvelle fenêtre, ni navigation privée, ni Réglages. Le portail ne peut pas remettre son menu tant que l'épreuve est ouverte.
- Raccourcis globaux (« Afficher / masquer Lasco », « Demander à Lasco ») coupés, rétablis à la fermeture.
- Pas de redémarrage pour une mise à jour : elle attend la fin de l'épreuve.

## Fermer

- Bouton, ⌘Q, « Quitter Lasco » (menu, Dock, icône) : confirmation native sur la fenêtre, « Quitter l'épreuve ? », « Votre sortie sera signalée à la correction. Votre copie déjà enregistrée est conservée. », boutons « Continuer l'épreuve » (par défaut) et « Quitter ». « Quitter » ferme seulement l'épreuve, pas Lasco.
- `examMode.finish()` ferme sans demander.
- À la fermeture : presse-papiers vidé, menu et raccourcis rétablis, autres fenêtres réaffichées, fenêtre du portail devant.

## Clé

- `LASCO_EXAM_ATTESTATION_KEY`, 32 caractères au moins. Au build, `scripts/write-exam-attestation-key.js` (lancé par les scripts `build*` et `publish*`) l'écrit dans `src/exam-window/attestation-key.generated.js`, ignoré par git. Sans clé valable, le module exporte `null` : l'app se construit, `available` vaut false. En CI de release, secret `LASCO_EXAM_ATTESTATION_KEY` (`release-auto-update.yml`).
- En développement (`NODE_ENV=development`), la variable est lue directement.
- Jamais journalisée, jamais envoyée à la page.
- Limite : la clé est dans le paquet de l'app, donc extractible par qui l'ouvre. Elle arrête la triche ordinaire (un navigateur qui se fait passer pour Desktop), pas l'ingénierie inverse.
- Rotation : nouvelle clé dans le build ; l'API accepte plusieurs clés (`EXAM_DESKTOP_ATTESTATION_KEYS`, séparées par des virgules) le temps que les anciennes versions disparaissent.

## Ce que Lasco ne peut pas empêcher

Sans l'entitlement Automatic Assessment Configuration d'Apple (et sans équivalent sous Windows et Linux), Lasco ne verrouille pas le système. D'après le code d'Electron (non vérifié en lançant l'app) :

- **macOS** : le kiosque passe en plein écran et pose les options de présentation qui masquent le Dock et la barre des menus et désactivent le changement d'app (⌘Tab), l'arrêt forcé, la fermeture de session et « Masquer ». Restent possibles : gestes du trackpad et Mission Control selon la version de macOS, autres écrans, appareils à côté. `setContentProtection` ne protège pas des apps qui capturent avec ScreenCaptureKit (documenté par Electron).
- **Windows** : le kiosque est un plein écran au-dessus des autres fenêtres. Alt+Tab, la touche Windows, Ctrl+Alt+Suppr et les autres bureaux restent possibles : ils sont signalés comme sorties (`blur`, `hidden`), pas bloqués.
- **Linux** : plein écran ; le gestionnaire de fenêtres décide du reste (raccourcis, bureaux). Pas de protection des captures (`setContentProtection` n'existe que sous macOS et Windows).

Les sorties sont signalées, pas empêchées : c'est la correction qui décide.

## Code et tests

- `src/exam-window/rules.js` : règles pures (adresse, navigation, défi, preuve, clé, raccourcis, menu).
- `src/exam-window/window.js` : fenêtre, Electron injecté.
- `src/exam-window/exam-preload.js` : pont de la fenêtre.
- `src/main.js` : `exam-mode-start`, `exam-mode-attest`, `exam-mode-finish`, garde du focus, du menu, de `showMainWindow`, de la sortie et des téléchargements.
- `scripts/test-exam-mode.js` : règles, fenêtre avec un faux Electron (kiosque, session, autres fenêtres, menu, presse-papiers, sorties, confirmation, `finish`), barrière IPC, preload. `scripts/test-ipc-gate.js` : pages restreintes.
