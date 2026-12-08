# Demonstration recording (« Apprendre une automatisation »)

The portal's learning mode lets a person show a task once: they do it in Lasco and on the web, a bar
lists every step it keeps, then « Terminer » sends the journal to the main agent, which designs the
automation (`automation_design`, « page web » trigger when the task starts on a site). The portal already
records writes in Lasco and the pages that were opened. Desktop relays the **gestures made inside web
tabs** while a recording runs.

Gestures stay on the device until « Terminer »: Desktop only hands them to the portal window that asked,
which keeps them in its journal. Privacy first: no secret, never the value of a sensitive field.

## Pieces

| Where | File | Role |
| --- | --- | --- |
| Web page | `src/browser-tabs/password-preload.js` (« Mode apprentissage », `installDemonstrationRecorder`) | Listens to trusted gestures while recording, names the element, sends `lasco-demo:action`. Same isolated world as the password manager (a sandboxed preload cannot require another file). |
| Main process | `src/browser-tabs/demonstration.js` | Per-window controller: recording on / off, checks every gesture again, strips sensitive values, emits to the portal. |
| Main process | `src/browser-tabs/manager.js` | Routes `lasco-demo:action` to the controller (main frame of one of the window's tabs only), tells a freshly loaded page that recording is on (`dom-ready`), marks agent actions. |
| Main process | `src/main.js` | `browser-demonstration-set-recording` (same `tabManagerFor` check as the other browser-tab channels); `lasco-demo:action` through the IPC gate. |
| Portal bridge | `src/preload.js` → `lascoDesktop.browserTabs.demonstration` | See below. |

## Bridge (`lascoDesktop.browserTabs.demonstration`)

Portal windows only. Contract: `DesktopDemonstrationAction` in `apps/frontend/types/lasco-desktop.d.ts` of
the portal; `PortalDemonstrationRecorderHost` (`portal-web-page-demonstration-bar.tsx`) drives it.

- `setRecording({ active })` → `{ ok, active }`. Turns recording on or off for every web tab of the window
  (open now or opened later). `active` must be `true` to record; anything else stops. A recording left on
  (portal reloaded mid-recording) stops by itself after 2 hours. Refused in a private window
  (`private-window`).
- `onAction(cb)` → `{ tabId, url, action, target, value? }`, in the order the person made the gestures:
  - `action`: `click` | `fill` | `select` | `check` | `submit` | `key`.
  - `url`: the page (main frame) where it happened, http(s) only, credentials removed.
  - `target`: role and accessible name, like the agents' accessibility tree (`agent-dom.js`):
    « button Envoyer », « textbox E-mail », « combobox Pays », « form signup ». 120 characters at most.
  - `value` (200 characters at most): the typed text (`fill`), the chosen option(s) (`select`, joined by
    « , »), `'true'` / `'false'` (`check`), `'Enter'` (`key`). **Absent** for a sensitive field, a field
    Lasco filled from the Vault or a saved address (`data-lasco-autofill`), a file input (local file name),
    an empty value, a click and a submit.

## Gestures

Only trusted events (`isTrusted`), main frame only, listened to in the capture phase:

- **click**: on an actionable element (link with `href`, button, `summary`, button-type input, ARIA
  `button` / `link` / `tab` / `menuitem*` / `option` / `switch` / `checkbox` / `radio` / `treeitem`,
  `onclick`), found from the clicked node up to 8 ancestors. Primary button only. Clicks inside a form
  field or on a `<label>` are left to `fill` / `check`; disabled elements are ignored.
- **fill**: once per field, with its final value: `change` of an input or textarea (the browser sends it
  when the field is left), never per keystroke. Rich editors (`contenteditable`): one fill when the zone
  loses the focus, if its text changed. The same value is never sent twice.
- **select**: `change` of a `<select>`.
- **check**: `change` of a checkbox or radio.
- **submit**: `submit` of a form (user-initiated; `form.requestSubmit()` by the page is untrusted). Target:
  « form » plus the form's `aria-label`, `name`, `title` or `id`, else the submitter's name.
- **key**: Enter in a single-line field or a rich editor (not Shift+Enter, not a textarea, not during IME
  composition). What was typed is sent first (`fill`), then the key, so the journal reads in order; the
  `change` that follows Enter does not send a second fill. Enter that submits a form can also produce the
  browser's click on the default button and the `submit`.

## Privacy rules

- **Sensitive fields** never send a value: the page runtime uses a copy of the agents' classifier
  (`isSensitiveField` in `agent-cdp.js`: `type="password"`, `autocomplete` `cc-*` / `current-password` /
  `new-password` / `one-time-code`, card filled from the Vault, names and labels such as password, mot de
  passe, IBAN, BIC, card number, CVC, code de vérification, OTP, PIN). The test checks both agree. The main
  process classifies the field attributes again and strips any value the page would still send.
- A field name is its label, placeholder, title or `name`: never its value.
- Nothing in **private windows** (no page runtime at all, method refused), nothing for the **shell** (it is
  not a tab), nothing for **portal pages** loaded in a tab (`isPortalDocument`), nothing for non-web pages
  (`file:`, extensions, Desktop pages).
- Gestures made by an **agent** (CDP input events are trusted) are dropped: tabs under agent control, and
  any tab during an agent action plus 800 ms.
- Messages are accepted only from the main frame of a web view owned by the window's tab manager, and only
  while that window records. Nothing is written to disk or logged.

## Limits

- Frames (`<iframe>`) are not recorded: the page runtime runs in the main frame only.
- Gestures between a navigation and `dom-ready` of the new page are lost (the runtime is told then).
- Tests: `scripts/test-demonstration.js` (page runtime played on a fake document: order, one fill per
  field, Enter, sensitive fields, naming, caps; controller: recording, URL and agent filters, contract
  fields; bridge wiring).
