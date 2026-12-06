# Passkeys des sites dans le Coffre (fournisseur de passkeys des onglets web)

Lasco Desktop sert aux sites des onglets web les passkeys rangées dans le Coffre chiffré de bout en bout
du portail, comme 1Password ou Bitwarden dans Chrome : créer une passkey sur un site l'enregistre dans
le Coffre, se connecter la propose. Contrat côté portail : ADR-006 (phase 3) et `docs/DEVELOPMENT.md`,
« Passkeys du Coffre », du dépôt `internal-portal`.

Les passkeys **du portail Lasco** lui-même restent servies par le système (feuille d'Apple) :
[passkeys.md](./passkeys.md).

## Qui fait quoi

| Étape | Où |
| --- | --- |
| Intercepter `navigator.credentials.create` / `.get` (`publicKey`) | page (`password-preload.js`, script injecté dans le monde de la page par `contextBridge.executeInMainWorld`) |
| Lire l'origine (`event.senderFrame.url`), vérifier le rpId, fabriquer `clientDataJSON` | processus principal (`src/browser-tabs/passkeys.js`) |
| Demander à la personne, vérification d'identité de l'OS, générer la clé, signer, enregistrer chiffré | coquille du portail (`browserTabs.passkeys.onRequest`) |
| Vérifier la réponse (rpIdHash, présence de l'utilisateur), rendre l'objet `PublicKeyCredential` | processus principal, puis page |

La clé privée d'une passkey ne passe jamais par Desktop ni par la page : elle est déchiffrée et utilisée
dans la mémoire de la coquille (WebCrypto, non exportable), qui ne renvoie que la signature.

## Pont (`lascoDesktop.browserTabs.passkeys`, `version: 1`)

Fenêtres du portail seulement (même contrôle `tabManagerFor` que les autres canaux des onglets). Absent :
le portail n'affiche rien et les sites gardent le WebAuthn de Chromium.

- `setEnabled({ enabled })` — le portail l'active quand le Coffre de bout en bout et la fonction sont
  disponibles (`VAULT_PASSKEYS_ENABLED` de l'API). Désactivé : toute demande en cours repart vers
  Chromium, les nouvelles aussi.
- `onRequest(cb)` → `{ requestId, tabId, type: 'create' | 'get', origin, host, rpId, rpName?, clientDataJSON,
  user?, pubKeyCredParams?, excludeCredentialIds?, allowCredentialIds?, userVerification, residentKey?,
  credProps?, agentControlled }`. `origin` et `host` sont lus sur le cadre ; `clientDataJSON` (base64url)
  est construit par Desktop avec le défi de la page. Aucun défi séparé n'est transmis.
- `onCancel(cb)` → `{ requestId, tabId }` — la page a abandonné (`AbortSignal`), l'onglet a navigué ou
  s'est fermé, une nouvelle demande l'a remplacée, ou le délai est passé (`timeout` de la page, borné à
  30 s – 10 min, 5 min par défaut). La fenêtre du portail se ferme.
- `respond({ requestId, result })` → `{ ok }` ou `{ ok: false, error: 'expired' | 'invalid-result' |
  'invalid-credential' }`. `result` :
  - `{ ok: true, credential }` : `{ id, rawId, response: { authenticatorData, attestationObject,
    publicKey, publicKeyAlgorithm, transports } }` (création) ou `{ id, rawId, response: { authenticatorData,
    signature, userHandle } }` (connexion), en base64url. Desktop refuse une réponse dont les données
    d'authentificateur ne portent pas le hachage du rpId de la demande ou n'ont pas le bit de présence de
    l'utilisateur ; il pose lui-même `clientDataJSON` (celui du portail est ignoré).
  - `{ ok: false, error: 'fallback' }` : la page retrouve le WebAuthn de Chromium (clé de sécurité,
    téléphone, « Utiliser un autre appareil »).
  - `{ ok: false, error: 'declined' }` : `NotAllowedError` pour la page.
  - `{ ok: false, error: 'invalid-state' }` : `InvalidStateError` (passkey déjà dans le Coffre pour ce
    compte, `excludeCredentials`).

## Règles

- **Onglets web seulement** : jamais une page du portail (pas de preload), jamais une fenêtre de
  navigation privée (pas de preload, méthodes refusées par `private-window/rules.js`), jamais un cadre
  imbriqué (le script rend la main à Chromium si `window !== window.top`).
- https seulement, plus `localhost`, `*.localhost`, `*.test` en développement.
- **rpId** : l'hôte de la page ou un parent jusqu'au domaine enregistrable (`tldts`). Un autre rpId est
  refusé avec `SecurityError`, comme Chromium, sans rien demander au portail.
- **Une cérémonie par onglet** : une nouvelle demande annule la précédente.
- **Agents** : un agent n'obtient jamais de clé privée ni ne lance une cérémonie seul. Une demande d'un
  onglet piloté par un agent porte `agentControlled: true` ; le portail le dit dans sa fenêtre, et chaque
  cérémonie exige un clic de la personne et la vérification d'identité de l'OS (`vault.verifyUser`).
- **Rien dans les journaux** : ni défi, ni identifiant de passkey, ni clé.
- La barrière IPC n'ouvre aux pages que `lasco-pk:request` et `lasco-pk:abort` (`PASSKEY_PAGE_CHANNELS`) ;
  le gestionnaire vérifie en plus que l'expéditeur est la vue principale d'un onglet de la fenêtre.

## Sémantique WebAuthn

- Attestation `none`, AAGUID de Lasco (`7a3c1e52-4b8d-4f0e-9c61-2d5e8b9a0f13`), `authenticatorAttachment:
  'platform'`, transports `['hybrid', 'internal']`.
- Drapeaux : UP toujours ; UV après la vérification d'identité de l'OS ; BE et BS (passkey synchronisée) ;
  compteur de signatures toujours à 0, comme les passkeys synchronisées d'Apple et de Google.
- Algorithmes : ES256 (-7), EdDSA (-8), RS256 (-257), dans l'ordre de préférence du site.
- `getPublicKey()`, `getPublicKeyAlgorithm()`, `getAuthenticatorData()`, `getTransports()` et `toJSON()`
  sont fournis ; `credProps` (`rk: true`) quand le site le demande.
- `PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()` répond `true` quand le fournisseur
  est actif, sinon la réponse de Chromium.

## Limites connues

- `mediation: 'conditional'` (suggestions de passkeys dans le champ de l'identifiant) : laissé à Chromium,
  la page n'est pas servie par le Coffre dans ce mode.
- Pas d'extensions `prf`, `largeBlob`, `hmac-secret` : un site qui les exige obtient les autres réponses
  sans elles.
- Pas de passkeys dans les iframes d'une autre origine (cadre imbriqué : Chromium).
- L'objet rendu imite `PublicKeyCredential` (même prototype quand il existe) mais n'en est pas une vraie
  instance créée par Chromium.

## Clé du Coffre scellée par l'OS (`lascoDesktop.vaultKeys`)

Le portail garde la clé de son Coffre de bout en bout sur l'appareil. Par défaut elle est chiffrée par une
clé WebCrypto non exportable dans IndexedDB : un script du portail peut s'en servir sans rien demander.
`vaultKeys` (`src/vault-keys.js`) la scelle par le trousseau de l'OS et ne la descelle qu'après la
vérification d'identité :

- `available()` → `{ ok, kind: 'os-keystore' | null, hardware: false, backend? }` (`keychain`, `dpapi`,
  ou le stockage de Linux ; `null` sans stockage chiffré, `basic_text` compris).
- `seal({ keyId, data })` → `{ ok, sealed }` : `data` en base64url, 4 Kio au plus, chiffrée par `safeStorage`
  d'Electron avec un lien aléatoire par `keyId` gardé dans `userData/vault-keys.json` (mode 600).
  Resceller un `keyId` rend les anciennes copies inutilisables.
- `unseal({ keyId, sealed, reason })` → `{ ok, data }` ou `{ ok: false, error: 'denied' | 'forgotten' |
  'invalid' | 'unavailable' }` : `vault.verifyUser({ reason })` d'abord.
- `forget({ keyId })` : les copies scellées ne se descellent plus (déconnexion, retrait de l'appareil).

**Ce n'est pas une clé matérielle.** `safeStorage` chiffre avec une clé du trousseau (« Lasco Safe
Storage » sur macOS) ou DPAPI ; la clé du Coffre passe en clair dans le processus principal le temps du
descellement. Une clé de la Secure Enclave (macOS) ou du TPM (Windows) qui ne sort jamais du matériel
demande un utilitaire natif signé (groupe de trousseau, `kSecAttrTokenIDSecureEnclave`, ou
`NCryptCreatePersistedKey` avec le fournisseur Platform Crypto) : le contrat ne change pas le jour où il
existe (`kind: 'secure-enclave' | 'tpm'`, `hardware: true`).

## Tests

`scripts/test-passkeys-provider.js` (règles d'origine et de rpId, contrôleur, vérification des réponses,
annulations, script de la page exécuté avec un faux `navigator`), `scripts/test-vault-keys.js`,
`scripts/test-browser-passwords.js` (code à usage unique).
