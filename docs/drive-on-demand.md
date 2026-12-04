# My Drive à la demande (macOS File Provider, Windows Cloud Files, Linux FUSE)

Conception. Complète `docs/drive-sync.md` (synchro complète, déjà en place).

## Deux modes, un réglage

Lasco > Réglages… > My Drive > **Synchronisation** :

| Mode | Ce que voit la personne | Où | Plateformes |
| --- | --- | --- | --- |
| **Complète** | Tous les fichiers copiés sur l'ordinateur, miroir exact de My Drive | Dossier au choix | macOS, Windows, Linux |
| **Intelligente** (défaut) | Tous les fichiers listés avec leur vrai nom et leur taille ; téléchargés à l'ouverture, gardés ensuite | macOS : barre latérale du Finder, sous Emplacements (`~/Library/CloudStorage/Lasco-…`). Windows et Linux : dossier vide au choix, par défaut `~/Lasco - <espace>` | macOS 13+, Windows 10 1809+, Linux avec FUSE 3 |

- **Complète** = le moteur actuel (`lib/desktop-drive-sync/` du portail, pont `driveSync`). Inchangé.
- **Intelligente** = le système de fichiers à la demande de l'OS, celui de OneDrive, Dropbox, Google Drive :
  - ouvrir un fichier (Finder / Explorateur, Spotlight, n'importe quelle app) le télécharge, l'app l'ouvre normalement ;
  - clic droit : « Toujours garder sur cet appareil » (télécharge et garde), « Supprimer le téléchargement » / « Libérer de l'espace » ;
  - l'OS libère de l'espace tout seul quand le disque se remplit (fichiers non gardés).
- Changer de mode ne déplace ni ne supprime rien : le dossier de la synchro complète reste où il est (la personne le supprime si elle veut), l'emplacement intelligent est retiré avec ses téléchargements.
- Linux : pas de fournisseur de fichiers dans l'OS ; un système de fichiers FUSE servi par Lasco en tient lieu (voir « Linux »). Pas de « Toujours garder » : le cache local garde les fichiers ouverts récemment (10 Go au plus), « Libérer de l'espace » dans les réglages le vide. Lasco fermé : le dossier est vide (démonté).

### Pourquoi pas de dossier au choix sur macOS

macOS impose l'emplacement d'un File Provider (`~/Library/CloudStorage/<App>-<domaine>`), pour OneDrive, Dropbox et Google Drive aussi depuis macOS 12.1. Seul le **disque** se choisit (domaine sur un autre volume, macOS 13+ : `NSFileProviderDomain(displayName:userInfo:volumeURL:)`). Windows laisse la racine de synchro n'importe où : dossier au choix.

## Version 1 : lecture seule

Comme la synchro complète, sens unique My Drive → ordinateur. Les fichiers sont en lecture seule dans l'emplacement intelligent (pas de création, modification, renommage ni suppression depuis le Finder / l'Explorateur : l'OS l'indique). L'écriture (dépôt, renommage, déplacement, corbeille vers My Drive) est la phase 2 : elle demande la résolution de conflits.

Documents natifs (pages) : absents en v1, comme en synchro complète.

## Session

La page du portail a la session (jeton d'accès de 15 min, rafraîchi par le cookie httpOnly que la page seule peut utiliser). Le jeton de rafraîchissement ne quitte jamais la page.

- La coquille du portail (fenêtre principale) envoie à Desktop `driveSync.setOnDemandSession({ userId, workspaceSlug, apiBase, accessToken, expiresAt })` à chaque nouveau jeton, et `null` à la déconnexion.
- **macOS** : Desktop l'écrit dans le conteneur du groupe d'apps (`~/Library/Group Containers/48UZ7QZ7W5.fr.lasco.desktop/session.json`, `0600`), lisible seulement par les apps signées par l'équipe et déclarant le groupe. L'extension le lit à chaque requête. Sans jeton valide (Lasco fermé depuis plus de 15 min, déconnecté) : l'extension répond `notAuthenticated` ; le Finder l'affiche, les fichiers déjà téléchargés restent utilisables.
- **Windows et Linux** : jeton gardé en mémoire du processus principal de Desktop (le relevé et les téléchargements tournent dans Desktop), jamais écrit sur le disque. Lasco fermé : Windows indique que le fournisseur ne répond pas, les fichiers gardés restent utilisables ; Linux démonte le dossier.
- Compte : l'emplacement est lié au compte et au workspace qui l'ont créé (comme le dossier de la synchro complète). Une session d'un autre compte n'est pas écrite ; déconnexion = session effacée, téléchargements gardés.

## Données lues

Mêmes routes que la synchro complète, droits de la personne :

- racine : `GET /user-document-admin/overview` → `root._id` (seulement l'identifiant de la racine) ;
- dossier : `GET /user-document-admin/folders/:id` → `subfolders`, `files` (`_id`, `fileId`, `fileName`, `updatedAt`) ;
- contenu : `GET /edrm-storage/files/:fileId/download` → URL présignée, téléchargée directement (pas via Desktop sur macOS).

En-têtes : `Authorization: Bearer`, `X-Workspace-Slug`.

Identifiants d'élément : `folder:<folderId>`, `file:<refId>` ; racine = conteneur racine de l'OS. Version du contenu = `fileId` (change à chaque nouvelle version), version des métadonnées = `nom + parent`. Taille : `GET /user-document-admin/folders/:id?withSizes=1` ajoute `size` (taille EDRM) à chaque fichier ; sans elle, macOS affiche « — », Linux lit jusqu'à la fin réelle (`direct_io`), Windows annonce 0.

### Changements

- Desktop signale l'ensemble de travail toutes les 60 s et à chaque changement vu par le portail (macOS : `NSFileProviderManager.signalEnumerator(for: .workingSet)` ; Windows et Linux : relevé fait par Desktop, `src/drive-on-demand/remote.js`).
- Le relevé parcourt My Drive dossier par dossier (comme `drive-source.ts`), le compare au dernier relevé gardé (macOS : conteneur du groupe ; Windows : données de Desktop) et remonte les éléments ajoutés, modifiés, déplacés, retirés. Un dossier illisible fait échouer le relevé : rien n'est retiré sur un relevé incomplet.
- Plus tard : un flux de changements côté API (curseur) pour éviter le parcours complet.

## macOS

### Pièces

- `Lasco.app/Contents/PlugIns/LascoFileProvider.appex` : extension `NSFileProviderReplicatedExtension` en Swift (`native/macos/file-provider/`), sandboxée, `com.apple.security.network.client`, groupe d'apps. Implémente `item(for:)`, `enumerator(for:)` (dossiers, ensemble de travail, changements), `fetchContents(for:)` ; `createItem` / `modifyItem` / `deleteItem` répondent « lecture seule » en v1. Capacités des éléments : lecture et énumération seulement.
- `lasco_file_provider.node` : module natif N-API (Objective-C) chargé par le processus principal, qui doit être l'app contenant l'extension : `addDomain({ id, displayName, volumePath? })`, `removeDomain(id)`, `signal(id)`, `rootPath(id)`, `status()`.
- `src/drive-on-demand/` : réglage, session (écriture dans le conteneur), boucle de signal, IPC.

### Signature (une fois, côté Apple)

1. developer.apple.com > Certificates, Identifiers & Profiles > Identifiers > « + » > App IDs > App : identifiant explicite `fr.lasco.desktop.fileprovider`, plateforme macOS, aucune capacité à cocher.
2. Profiles > « + » > Distribution > **Developer ID** > App ID `fr.lasco.desktop.fileprovider` > certificat Developer ID Application de l'équipe > télécharger le `.provisionprofile`.
3. Secret GitHub du dépôt Desktop `MAC_FILEPROVIDER_PROFILE` = le profil en base64 (`base64 -i Lasco_FileProvider.provisionprofile | pbcopy`).
4. Groupe d'apps `48UZ7QZ7W5.fr.lasco.desktop` : préfixé par l'équipe (style macOS), rien à déclarer dans le portail Apple ni dans le profil de l'app (`MAC_PROVISIONING_PROFILE` des passkeys inchangé). macOS 15 ne demande rien tant que l'app et l'extension sont signées par l'équipe 48UZ7QZ7W5 (une signature ad hoc de développement, elle, déclenche « Lasco souhaite accéder aux données d'autres apps »).
5. Release : `scripts/prepare-file-provider-signing.js` écrit le profil et les entitlements de l'extension (identifiant d'application, équipe), compile l'extension (`scripts/build-file-provider.mjs`, `swiftc`, arm64 + x86_64) ; `afterPack` la copie dans `Contents/PlugIns`, `build/hooks/file-provider.js` la signe avant le reste ; la vérification de la release contrôle profil et entitlements.
6. Sans le secret (ou build de dev) : pas d'extension, le mode Intelligente est grisé sur macOS.

## Windows et Linux : moteur commun

Tout tourne dans le processus principal de Desktop (`src/drive-on-demand/`) :

- `virtual.js` : session en mémoire, emplacement (dossier, compte, workspace), relevé toutes les 60 s, dossier au choix (Réglages > My Drive > Emplacement > « Changer… », dossier vide seulement ; l'ancien emplacement est retiré).
- `remote.js` : relevé de My Drive dossier par dossier, URL présignée du contenu.
- `tree.js` : arbre (noms nettoyés comme `sanitizeSegment`, doublons suffixés par la fin de l'id comme le miroir), différence, `reconcile` (Windows).
- `cache.js` : un fichier par version (`fileId`), `.part` puis renommé, un seul téléchargement par version, HTTPS seulement, 5 Go par fichier au plus, éviction des plus anciens.
- Module natif par plateforme, compilé par `scripts/build-drive-on-demand.mjs` (N-API, ABI stable) dans `build/native/<plateforme>-<arch>/`, embarqué dans `resources/native` par `afterPack`. Absent (build local sans compilateur) : Intelligente grisée.
- Fermeture de Lasco (`will-quit`) : démontage (Linux), déconnexion (Windows), rien n'est retiré.

## Windows

### Pièces

- `lasco_cloud_files.node` (`native/windows/cloud-files`, C++, `cfapi.h`, `cldapi.lib`) :
  - `register({ rootPath, id, displayName, version })` → `CfRegisterSyncRoot` (hydratation progressive, population complète, fournisseur `{9E0A8D2B-6C3E-4F57-9B7A-1C5D4A3E2F10}`) ;
  - `connect(rootPath, onFetch(requestId, identity, offset, length))` → `CfConnectSyncRoot`, `FETCH_DATA` et `CANCEL_FETCH_DATA` remontés au JS ; `transfer(requestId, cachePath)` envoie le fichier du cache par morceaux de 4 Mo (`CfExecute TRANSFER_DATA`, sur un autre fil), `fail(requestId)` ;
  - `createPlaceholders(dir, items)` (lecture seule, marqués synchronisés), `updatePlaceholder(path, { identity, size, mtime })` (nouvelle version : contenu local libéré), `revert(path)`, `isHydrated(path)`, `disconnect()`, `unregister(rootPath)`.
- `backend-windows.js` : applique le relevé sur le disque par `reconcile` (fichiers retirés, puis parents d'abord : déplacement, création, mise à jour ; un échange de noms passe par un nom provisoire ; dossiers retirés en dernier). L'état réellement posé est gardé dans `userData/on-demand-<id>.json` : un échec est repris au relevé suivant.
- Identité d'un fantôme : `file:<refId>|<fileId>` ; FETCH_DATA télécharge la version `fileId`.
- « Toujours conserver sur cet appareil » / « Libérer de l'espace » : Explorateur et Windows, rien à faire côté Lasco.
- Retrait (autre compte, mode Complète, désactivation) : fichiers téléchargés rendus ordinaires (`revert`), fantômes supprimés, dossiers vides retirés, racine désinscrite.

## Linux

- `lasco_drive_fuse.node` (`native/linux/drive-fuse`, C, libfuse 3.10+, API 3.1) : système de fichiers en lecture seule (`-oro`). `setTree([{ path, id, isDir, size, mtime }])` remplace l'arbre servi ; `open` d'un fichier appelle `hydrate(slot, id)` dans le fil JS (fonction thread-safe) et attend `complete(slot, cachePath | null, errno)` (10 min au plus), puis lit le fichier du cache. `mount(dossier, nom, hydrate)`, `unmount()`.
- `backend-linux.js` : `fusermount3 -uz` d'abord (montage laissé par un arrêt brutal), dossier vide exigé, cache plafonné à 10 Go. Session expirée : `EACCES` ; réseau : `EIO`.
- Prérequis : paquet `fuse3` (le .deb le recommande). Sans lui, le module ne se charge pas et les réglages disent d'installer `fuse3`.
- Build : `libfuse3-dev` et `pkg-config` ; release compilée sur Ubuntu 22.04 (glibc la plus ancienne possible).

## Essais

- `scripts/test-drive-on-demand.js` (CI, toutes plateformes) : arbre, `reconcile`, cache, backends avec des modules simulés, moteur.
- `scripts/test-drive-on-demand-native.js` : vrai module, vrai système de fichiers ; jobs CI `drive-on-demand-linux` (ubuntu-22.04) et `drive-on-demand-windows`. En local sous macOS : Docker (`--device /dev/fuse --cap-add SYS_ADMIN`), vérifié avec Debian 12 (libfuse 3.14) et Ubuntu 22.04 (3.10).

## Garanties

- Jamais de suppression définitive d'un fichier de la personne : en v1 l'emplacement intelligent ne contient que des copies de My Drive (lecture seule) ; retirer l'emplacement retire des copies.
- Confinement : les noms sont nettoyés comme en synchro complète (`sanitizeSegment`), aucun chemin fourni par la page.
- Session : jeton d'accès seul, 15 min, jamais le jeton de rafraîchissement ; jamais écrit hors du conteneur du groupe (macOS) ou de la mémoire (Windows, Linux).
- Contenu : URL présignée HTTPS seulement, identifiant de version vérifié (`[A-Za-z0-9_-]`) avant tout chemin de cache.

## Étapes

1. macOS : extension lecture seule, module natif, réglage, session. Essai en build signé de développement.
2. Windows (Cloud Files) et Linux (FUSE) : modules, moteur commun, réglage du dossier, CI. Reste : essai sur un vrai PC Windows (Explorateur, « Libérer de l'espace »).
3. API : `size` sur les références de fichiers, flux de changements.
4. Écriture vers My Drive (phase 2), les deux plateformes.
