# Raccourcis clavier

La page du portail gère ses raccourcis (`lib/portal-tabs/shortcuts.ts` du portail). Quand le focus est dans une page web (vue native), elle ne voit pas le clavier : Desktop intercepte les touches dans `before-input-event` (`src/browser-tabs/manager.js`).

| Touches (macOS / Windows, Linux) | Action | Où |
| --- | --- | --- |
| ⌘N / Ctrl+N | Nouvelle fenêtre sur un nouvel onglet | Menu Fichier (vrai raccourci natif) |
| ⌘⇧N / Ctrl+Maj+N | Nouvelle fenêtre de navigation privée (docs/private-browsing.md) | Menu Fichier (vrai raccourci natif) |
| ⌘, / Ctrl+, | Réglages de Lasco. Windows / Linux : fenêtre sans cadre, donc sans barre de menus visible : Desktop lit Ctrl+, sur la fenêtre et les onglets web (`isOpenSettingsShortcut`), et le menu ☰ du portail propose « Réglages de Lasco… » (pont `appSettings.open(section?)`) | Menu (macOS), `before-input-event` (ailleurs) |
| ⌘1–8, ⌘9 / Ctrl+1–8, Ctrl+9 | Onglet N, dernier onglet | Relayé |
| ⌃Tab, ⌃⇧Tab, ⌘⌥→ / ⌘⌥←, ⌘⇧] / ⌘⇧[ | Onglet suivant / précédent | Relayé |
| ⌘⌥1–9 / Ctrl+Maj+1–9 | Agent N de la colonne Lasco AI | Relayé |
| ⌘D, ⌘Y, ⌘/ | Favori, historique, liste des raccourcis | Relayé |
| ⌘⇧A / Ctrl+Maj+A | Rechercher dans les onglets (bulle de la coquille, aussi les onglets des autres fenêtres, voir `docs/tab-windows.md`) | Relayé (`search-tabs`) |
| ⌘⇧R | Recharger sans le cache | Vue native |
| ⌘⇧J / Ctrl+J | Téléchargements | Relayé (`downloads`) |
| ⌘⇧S / Ctrl+Shift+S | Capturer la page entière (docs/page-capture.md) | Relayé (`capture-full-page`) |
| ⌘F, ⌘G / ⌘⇧G | Rechercher dans la page : `findInPage` de la vue pour une page web ; sur une page du portail, la page cherche elle-même dans son DOM (`lib/portal-tabs/dom-find.ts` du portail) | Vue native ou page |
| ⌘L, ⌘T, ⌘P, ⌘R, zoom, ⌘[ ⌘] | Inchangés (zoom : onglet actif, retenu par site, docs/zoom-and-pdf.md) | Vue native ou relayé |
| ⌘K / Ctrl+K | Recherche unifiée (palette) de la coquille, curseur dans le champ | Vue native → `search-module` (`app-menu-command`). Une page du portail ouverte dans l'onglet garde la touche : elle ouvre la même palette et la laisse à ses éditeurs. Coquille VM ou fenêtre privée : la barre d'adresse. |
| Balayage horizontal (piste tactile, macOS) | Page précédente / suivante | `swipe` sur la fenêtre (réglage « Balayer entre les pages » : deux ou trois doigts ; doigts vers la droite = précédent). Secours : débordement horizontal (`gestureScrollBegin` / `End`, anciens `scroll-touch-*`, et `deltaX`), seulement au bord, pas pendant un défilement intérieur. |
| Bouton retour / avancer (Windows, Linux) | Page précédente / suivante | `app-command` `browser-backward` / `browser-forward` |

**Relayé** : `resolveRelayedShellShortcut` (`src/browser-tabs/shell-shortcuts.js`) envoie l'action sur `browser-tab-shortcut` (`{ tabId, action }`) après avoir rendu le focus à la page du portail, qui l'exécute quel que soit l'onglet. La touche physique (`input.code`) compte : sur un clavier AZERTY, ⌘1 donne `key` = « & ».

Les agents utilisent Ctrl+Maj hors macOS : Ctrl+Alt est AltGr sur un clavier AZERTY (`#`, `@`, `~`).

Tests : `scripts/test-shell-shortcuts.js` (⌘K relayé depuis une page web), `scripts/test-history-gesture.js` (balayage, `app-command`, débordement).
