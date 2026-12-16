# Micro et caméra (voix des agents, appels du portail)

Le portail propose la dictée et le mode vocal du chat Lasco AI (PR programisto-labs/internal-portal#2539) et les appels entre membres (LiveKit : caméra, partage d'écran). Dans Lasco Desktop :

- **macOS** : entitlements `com.apple.security.device.audio-input` et `com.apple.security.device.camera` (`build/entitlements.mac.plist`, runtime renforcé) et textes `NSMicrophoneUsageDescription` / `NSCameraUsageDescription` (`build.mac.extendInfo` de `package.json`). La première demande affiche la boîte système ; un refus se change dans Réglages Système > Confidentialité > Micro (ou Caméra).
- **Permissions** (`src/media-permissions.js`). Electron accorde tout sans règle ; on en pose :
  - session du portail (`persist:portal`, fenêtre principale et fenêtre d'appel) : micro **et caméra**, pour une page du portail seulement (`isPortalNavigationUrl` ; l'origine du cadre décide, la fenêtre d'appel `about:blank` a celle du portail) ; sur macOS, accès système au micro et/ou à la caméra demandé à la première utilisation, refus si l'un des deux demandés est refusé ;
  - partage d'écran du portail (`display-capture`) : page du portail seulement, jamais depuis la fenêtre d'examen (docs/screen-sharing.md) ;
  - onglets web (sessions des onglets web (`persist:bp-…` par profil et workspace, `persist:browser-tabs` sans profil, docs/browser-profiles.md)) : micro et caméra demandés par site, comme les autres autorisations (docs/site-permissions.md) ;
  - autres permissions : inchangées.
- Windows / Linux : réglages de confidentialité du système.

Tests : `scripts/test-media-permissions.js`.
