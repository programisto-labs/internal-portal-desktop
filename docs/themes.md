# Apparence de la fenêtre : Lasco, Verre, thèmes du Chrome Web Store

Deux réglages distincts :

- **Mode** (clair, sombre, système) : celui de toujours, inchangé.
- **Thème** (par profil de navigation) : `lasco` (défaut), `glass` (Verre) ou `chrome:<id>` (thème du Chrome Web Store installé).

Desktop garde le thème ; la coquille du portail l'affiche. Sur le web, seuls Lasco et Verre existent (gardés dans le `localStorage` du portail).

## Installer un thème

« Ajouter à Lasco » sur une page de thème du Chrome Web Store (ou `browserExtensions.install`) passe par le même téléchargement vérifié que les extensions (CRX3, signatures, SHA-256). Un paquet dont le manifeste a une clé `theme` n'est pas chargé comme extension : il est remis à `src/themes` (`install`), qui le range dans `userData/themes/<profil>/<id>/<version>/` et le rend actif, comme Chrome (pas de demande d'autorisation : un thème n'a aucun droit). Une nouvelle version remplace l'ancienne. Applications : toujours refusées.

Page du store : `chrome.management.getAll` liste aussi les thèmes installés (`type: 'theme'`), donc la page d'un thème installé propose « Supprimer de Lasco » (`chrome.management.uninstall` → `themes.uninstall`), et passe sur ce bouton dès la fin de « Ajouter » (`chrome.management.onInstalled`).

## Lecture d'un thème (`src/themes/chrome-theme.js`)

- Couleurs lues : `frame`, `frame_inactive`, `toolbar`, `tab_text`, `tab_background_text`, `bookmark_text`, `toolbar_text`, `toolbar_button_icon`, `omnibox_background`, `omnibox_text`, `ntp_background`, `ntp_text`, `ntp_link`. Absentes : déduites (cadre ← couleur moyenne de l'image du cadre ← barre d'outils ← fond du nouvel onglet).
- Images lues : `theme_frame`, `theme_toolbar`, `theme_tab_background`, `theme_ntp_background`. Chemins relatifs du paquet seulement, extensions d'image seulement, jamais une URL (`safeImagePath`).
- `tints` : ignorées.
- **Lisibilité** : un texte du thème qui ne se lit pas sur son fond (contraste < 3) est remplacé par un texte clair ou foncé. Le fond d'une zone avec image est la couleur moyenne de l'image (`frameSurface`, `ntpSurface`, renvoyées à la coquille).

## Pont `lascoDesktop.browserThemes` (coquille seulement)

- `get()` → `{ ok, choice, active, installed, recent }`. `active` : thème Chrome actif, couleurs et images en data URL (fond du nouvel onglet en JPEG, 2560 px de large au plus). `installed` : tous les thèmes avec un aperçu réduit (360 px), les plus récemment utilisés d'abord. `recent` : les 3 premiers.
- `setChoice({ choice })`, `uninstall({ id })`, `onChange(cb)` (événement `browser-themes-changed`, aussi envoyé quand la fenêtre change de profil de navigation).
- Le profil visé est celui des onglets web de la fenêtre qui appelle.

## Réglages > Général > Apparence

Ligne « Mode », puis une grille « Thème » : Lasco, Verre et chaque thème installé (miniature dessinée à partir de ses couleurs et de ses images, × pour le retirer), et « Plus de thèmes… », qui ouvre la catégorie Thèmes du Chrome Web Store dans un onglet.

## Côté portail

- Mode Verre : la fenêtre est déjà transparente (Mica sur Windows). Sur macOS, Desktop passe le flou natif de la matière `sidebar` (teintée) à `under-window` (légère) pour que le bureau et les autres apps se voient à travers la coquille (`syncWindowMaterial`, à chaque changement de thème ou de profil de la fenêtre). La coquille rend le cadre et les colonnes translucides.
- Thème avec une photo de nouvel onglet : la photo devient le fond de toute la fenêtre (voir le portail).
- Thème Chrome : couleur du cadre (barre latérale, barre d'onglets) ; image du cadre posée en haut à la hauteur de la barre d'onglets, répétée en largeur ; couleurs de la barre d'outils sur l'onglet actif et la barre d'adresse ; image du nouvel onglet, avec ses blocs en verre dépoli. Les pages gardent le mode clair ou sombre choisi.
- Code : `apps/frontend/lib/portal-tabs/browser-theme.ts`, `components/appearance/`, bloc « Thème de la fenêtre » de `globals.css` (dépôt `internal-portal`).

Tests : `scripts/test-themes.js`.
