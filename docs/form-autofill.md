# Form autofill of the web tabs

The in-app browser fills names, addresses, e-mail and phone fields from the person's saved
addresses, like Chrome's « Addresses and more » (Safari « Contacts », Brave « Addresses »). Passwords
stay with the password manager (`docs/passwords.md`); payment cards: see « Payment cards » below.

The addresses live on the Lasco server (per account, encrypted). The portal (the trusted main
window) reads them and pushes them to Desktop, which keeps them **in memory only**, never on disk.

## Pieces

| Where | File | Role |
| --- | --- | --- |
| Web page | `src/browser-tabs/password-preload.js` (second half) | Classifies address fields, reports the focused one, fills a form, reports a sent address form. Same isolated world as the password manager (a sandboxed preload cannot require another file). |
| Main process | `src/browser-tabs/form-autofill.js` | Per-window controller: profiles, popover rows, fill requests, captures. |
| Main process | `src/browser-tabs/password-popover.js` | The popover under a field, shared with the password manager (`owner`: `password` / `autofill`). |
| Main process | `src/browser-tabs/manager.js` | Routes `lasco-af:*` page messages to the controller; `autofillSetProfiles`. |
| Portal bridge | `src/preload.js` → `lascoDesktop.browserTabs.autofill` | See below. |

## Bridge (`lascoDesktop.browserTabs.autofill`)

Portal windows only (same `tabManagerFor` check as the other browser-tab channels).

- `setProfiles({ enabled, profiles: [{ id, fields }], labels? })` → `{ ok, enabled, count }`. `fields`:
  `givenName`, `familyName`, `organization`, `addressLine1`, `addressLine2`, `postalCode`, `city`,
  `region`, `country`, `email`, `phone` (one-line text). Most used first. `labels: { title, manage }`
  in the person's language. `enabled: false` (setting off, logout) drops everything.
- `fill({ tabId, host, fields })` → `{ ok, filled, types }` or `{ ok: false, error }` — agent tool
  `browser_autofill`: fills the address form of the page without popover (the form the person is in, else
  the page's largest address form), empty fields only, never sends it. Refused unless `host` is the host the
  tab shows **now** (`host-mismatch`), over https or a local host (`unsupported-page`); `no-address-form`.
  `types` lists the filled field types: the values never go back to the agent. The filled fields carry
  `data-lasco-autofill`; the agent's page snapshot (`agent-dom.js`) then shows « filled by Lasco » instead of
  their value. A trusted keystroke in the field (person or agent typing), `browser_select_option` or a cleared
  field removes the mark.
- `onCapture(cb)` → `{ tabId, captureId, host, fields }` — an address form was sent with values that no
  profile covers yet. The portal asks whether to save them.
- `onUsed(cb)` → `{ tabId, profileId, filled }` — a form was filled with this profile (`filled` fields).
- `onAction(cb)` → `{ tabId, host, action: 'manage' }` — « Gérer les adresses… » in the popover.

## Page runtime

- Field type: `autocomplete` token first (`given-name`, `family-name`, `name`, `organization`,
  `street-address`, `address-line1/2`, `postal-code`, `address-level2/1`, `country[-name]`, `email`,
  `tel[-national]`), then `type="email"` / `type="tel"`, then hints in name, id, placeholder,
  aria-label and label text (French, English, German, Spanish, Italian, Portuguese, Dutch words).
  `cc-*`, passwords, one-time codes, usernames, search, coupons, IBAN, dates are never address fields.
  « Nom » alone (no first-name field) is the full name.
- An address form: a form (or the page outside forms) **without a password field**, with two kinds of
  address fields at least, or a field the site marked with `autocomplete`. Login forms go to the
  password manager.
- Focus or click on an address field (trusted events) sends its type and rectangle; the popover lists
  the profiles that have a value for that type (that value first, the rest of the address below), then
  « Gérer les adresses… ». No popover without such a profile. Keys, arming (300 ms), closing rules:
  the same as the password popover.
- Fill: the field that opened the popover and every **empty** address field of the same form (a value
  the person typed elsewhere is kept); `<select>` (country, region) by option text or value, accents
  ignored. Values are written through the native value setter plus `input`/`change`.
- Capture: `submit`, click on a submit control, Enter in a field. Three kinds of fields and three values
  at least, a name or an address line among them. Values just filled from a profile (10 min) are not
  offered again; the main process also drops a capture that a profile already covers, and the same
  form sent twice within 30 s.

## Rules

- https only (plus `localhost`, `127.0.0.1`, `*.localhost`, `*.test`), main frame only.
- A fill is sent only if the tab still shows the host the popover was opened for.
- Messages are accepted only from the main frame of a web view owned by the window's tab manager.
- Tests: `scripts/test-form-autofill.js`.

## Payment cards (`lascoDesktop.browserTabs.cards`)

Cards of the portal's end-to-end Vault (ADR-006 of the portal), in the same popover, under card fields of
the page **and of payment frames of another site** (Stripe, Adyen, Braintree, Checkout.com, Mollie…).
Main process: `src/browser-tabs/card-autofill.js`; page: `password-preload.js` (« Cartes bancaires »).

- `setCards({ enabled, cards?, labels? })` → `{ ok, enabled, count }`. `cards: [{ id, label, brand, last4,
  expiry, expired }]`: suggestions only, **never the number nor the CVC** (a full number in `last4` is
  dropped). `labels: { title, manage, expired }`. In memory only; `enabled: false` drops everything,
  pending requests included.
- `onFillRequest(cb)` → `{ tabId, host, frameHost?, cardId, requestId }` — the person picked a card in the
  popover (trusted focus or click, popover armed after 300 ms). `requestId` is tied to that choice:
  **single use, 2 min**, dropped by a navigation, a new choice in the tab or `setCards(false)`.
- `fill({ tabId, host, requestId, card: { number, holder?, expMonth?, expYear?, cvc? } })` →
  `{ ok: true, filled, types }` or `{ ok: false, error: 'unknown-request' | 'host-mismatch' | 'no-card-form'
  | 'unsupported-page' | 'invalid-card' }`. The portal calls it once, after the OS identity check. Desktop
  fills the main frame and the payment frames of the page (the frame that took the focus, `frameHost`, and
  frames of known payment hosts, by registrable domain), then forgets the card: nothing is kept or logged.
- `onAction(cb)` → `{ tabId, host, action: 'manage' }` — « Gérer les cartes… ».

Fill rules:

- Card field types: `autocomplete` `cc-number`, `cc-name` (`cc-given-name`, `cc-family-name`), `cc-exp`,
  `cc-exp-month`, `cc-exp-year`, `cc-csc`, then hints in name, id, placeholder, aria-label, label (French,
  English, German, Spanish, Italian, Dutch). The page runtime uses a copy of the same classifier
  (`cardFieldTypeOf`, checked by the test).
- The field in focus and the **empty** card fields of the same form (or of the frame); `<select>` for month
  and year; expiry written as the field expects (`MM/AA`, `MM / AA`, `MM/AAAA`, two-digit year).
- Filled fields carry `data-lasco-autofill="card"`: the agent's page state marks them sensitive (no value),
  and an agent cannot type in them (`sensitive-field`), with or without `cc-*`.
- **Never submits** the form. A payment frame is filled by `WebFrameMain.executeJavaScript` (the frame is the
  card's recipient anyway); the isolated world of the page never sees the card.
- Payment frame focus: the page loses the focus to a cross-site https `<iframe>` of a known payment host,
  or titled like a card form: the popover opens under the frame.
- Not in private windows (methods refused), main-frame preload only, https only (plus local hosts).
- Tests: `scripts/test-card-autofill.js` (classifier, expiry, controller, single-use requests, fill script
  run against a fake frame).
