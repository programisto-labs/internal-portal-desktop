# Passkeys natives (macOS)

Lasco Desktop sert les passkeys du système (trousseau iCloud, 1Password, Bitwarden…) à la page de
connexion de **Lasco**, avec la feuille native d'Apple, comme Safari. Electron 45 :
`app.configureWebAuthn({ platformPasskeys: true })` (`src/passkeys/index.js`).

## Ce que ça couvre, et ce que ça ne couvre pas

- **Couvert** : les domaines associés à l'app (`webcredentials:` de l'entitlement Associated
  Domains), donc la connexion par passkey au portail (`PASSKEY_RP_ID` / `PASSKEY_ORIGIN` de l'API).
- **Pas couvert** : les sites tiers dans les onglets web (Google, GitHub…). Apple ne sert les
  passkeys d'un domaine qu'aux apps listées dans son fichier `apple-app-site-association`. Un
  navigateur comme Chrome utilise une autre API (`ASAuthorizationWebBrowserPublicKeyCredentialManager`,
  entitlement « web browser public key credential » accordé par Apple), qu'Electron n'implémente pas.
  Les passkeys des sites tiers passent donc par le Coffre de Lasco : voir
  [passkeys-provider.md](./passkeys-provider.md).
- Les passkeys de la plateforme ne servent pas les requêtes d'une iframe d'une autre origine.
- `prf` et `largeBlob` ne sont pas pris en charge par ce moyen.

## Activation

Rien n'est configuré tant que l'app n'embarque pas son profil de provisionnement
(`Contents/embedded.provisionprofile`) : sans lui, macOS ignorerait l'association et la requête
échouerait. Build de dev, build non signé, Windows et Linux : aucun changement.
`LASCO_DISABLE_PASSKEYS=1` coupe tout au lancement.

### Une fois, côté Apple et GitHub

1. Apple Developer : activer **Associated Domains** sur l'App ID `fr.lasco.desktop`, puis créer un
   profil de provisionnement **Developer ID** pour cet App ID.
2. GitHub (dépôt Desktop) : secret `MAC_PROVISIONING_PROFILE` = le profil en base64
   (`base64 -i profil.provisionprofile | pbcopy`). Variable facultative `LASCO_PASSKEY_DOMAINS`
   (défaut `app.lascoapp.com`, plusieurs domaines séparés par des virgules).
3. Portail : `APPLE_APP_SITE_ASSOCIATION_APP_IDS=48UZ7QZ7W5.fr.lasco.desktop` sur le frontend, qui
   publie `/.well-known/apple-app-site-association` (`webcredentials`).

La release (`.github/workflows/release-auto-update.yml`) lance `scripts/prepare-passkeys-signing.js` :
avec le secret, il écrit le profil et `build/entitlements.mac.passkeys.plist` (entitlements de base +
Associated Domains + identifiant d'application) et les passe à electron-builder ; la vérification
de la release contrôle que l'app publiée les porte. Les processus fils gardent les entitlements de
base (`entitlementsInherit`).

### Origine vérifiée par l'API

Le système renvoie `clientDataJSON.origin = "https://<rpId>"` (le domaine associé), pas l'origine
de la page. L'API accepte donc aussi `https://<PASSKEY_RP_ID>` (même domaine, déjà vérifié).

### Essai avec un build de développement

Entitlement `webcredentials:app.lascoapp.com?mode=developer` (`LASCO_PASSKEY_DOMAINS`), profil de
développement embarqué, puis `swcutil developer-mode -e true` sur le Mac : macOS lit alors le
fichier d'association directement sur le domaine, sans le cache d'Apple.
