# AM Phase 1, slice 3: the recorder (RC-01 – RC-04)

Date: 2026-12-19 · Branch `feat/am-p1-recorder`, stacked on `feat/am-p1-spec-fixes`

## Intent

A tester who is not an engineer should get an automated test by clicking through the application once. The recorder watches them in a real browser and produces a srckube/v1 spec, plus the elements it found. It saves both through the slice-2 routes, so the test can be queued and replayed by the local agent straight away.

The requirements doc decided earlier that recording reaches the tester's browser through the **local agent**, not an extension. Playwright is the default engine and the recording engine.

## Goals

- **RC-01.** `srckube-agent record TC-n --app <application> --url <base URL>` opens a headed Chromium on the base URL for test case TC-n.
- **RC-02.** Clicks, typing, selects, the Enter/Tab/Escape keys and address-bar navigation are captured as keyword steps, in real time. Each step prints in the terminal as it is captured, and the toolbar shows the step count.
- **RC-03.** A floating toolbar in the page offers:
  - **Assert**: point at an element, then pick "is visible" or "contains <text>". The text is prefilled with the element's text and can be edited.
  - **Pause / Resume.**
  - **Data**: turns the last typed value into `${data.<column>}`.
  - **Secret**: turns the last typed value into `${secret.<name>}`.
  - **Stop.**
- **RC-04.** A value typed into a password field becomes `${secret.<name>}` automatically and never leaves the page. It doesn't reach the terminal, the local file or the server.
- Every step's element is either an element already in the object repository for that application, or a new element with locators that were verified on the live page.
- On Stop, the recorder:
  - always writes `TC-n.recording.json`, holding the spec, the new elements and data samples, but no secrets;
  - creates the new elements (`POST /api/v1/objectrepo/elements`);
  - saves the spec as a new version (`POST /api/v1/automation/tests/TC-n/versions`, with `baseVersion` = the latest version seen when recording started).
- The saved test replays green through the orchestrator and the agent.

## Non-goals (this slice)

- **Starting from the srckube web UI.** A "Record" button would need the orchestrator to hand an interactive job to a local agent. That is a follow-up. RC-01's "from a test case" is met by naming the test case on the command line.
- **Uploads, new tabs/popups, frames and dialogs** (also in RC-02). They are detected and listed as "not recorded yet" in the toolbar and the summary, never silently dropped. They need new keywords (upload, switch tab/frame, accept dialog) and engine support.
- **RC-05** (insert at step N), **RC-06** (network capture to API drafts) and **RC-07** (API import).
- **Writing dataset values into testRepoService.** Data columns become `${data.col}` references. The values typed during recording are kept as samples in the local file and printed in the summary.
- **Selenium recording** (IE mode). Later, with the Windows work.

## Anti-goals

- **A recording that replays differently from what the tester did.** Every kept locator must resolve to exactly the element the tester touched, checked on the page at capture time. A guessed locator is never kept.
- **A typed password appearing anywhere off the page.**
- **A save that overwrites someone else's newer version.** baseVersion makes that a 409. The local file keeps the recording.
- **Clobbering an existing element.** An existing element is only reused when one of its own locators resolves to the touched element. Otherwise the new element gets a free name.

## Approaches considered

1. **Our own recorder (chosen by the owner).** An injected page script plus a shadow-DOM toolbar, both through Playwright's public `addInitScript` and `exposeBinding`. Locators are verified by the agent. We own the heuristics, about 400–600 lines plus tests, and the output is exactly srckube/v1, with Data, Secret and element names built in.
2. **Wrapping Playwright codegen** (`context._enableRecorder`, JSONL output). Its locator choice is battle-tested. Against it: a private API, a second toolbar for Data and Secret, and selector strings to parse back into srckube locators.
3. **A browser extension, or recording through the web app.** Ruled out: the requirements doc chose the local agent, and proxying or iframing a customer's application breaks on CSP, frame options and cross-origin rules.

## Design

### Where the code lives

All new code is in `automation/agent/src/record/`, plus one CLI subcommand.

| File | Does |
|---|---|
| `page/recorder.ts` | The in-page script, self-contained and injected with `addInitScript`. It listens to events, describes the target element, and draws the toolbar in an open shadow root. It has no imports, because it is serialised into the page. |
| `candidates.ts` | Builds locator candidates from a page-side description, in OR-02 order: role+name, testId, label, text, css, xpath. |
| `verify.ts` | Keeps a candidate only when Playwright resolves it to exactly one element and that element is the touched one (compared with `===` in the page). Keeps up to 4. |
| `naming.ts` | `Page.Name` from the URL path and the element's accessible name, PascalCase, unique within the application. |
| `steps.ts` | The pure reducer from captured events to srckube/v1 steps (fill coalescing, masking, Data/Secret, assertions). |
| `session.ts` | Ties together the browser, the binding, matching against existing elements, verification, steps and terminal output. |
| `save.ts` | Writes the local file, then elements, then the version. Handles 409s. |
| `deviceLogin.ts` | Keycloak OAuth device flow (RFC 8628) on the public `mern-app` client, with refresh. |
| `cli.ts` | `srckube-agent record`. Today's arguments run the agent, unchanged. |

### Capture (page side)

The script attaches capture-phase listeners on `document`:

- **`click`** emits a click on the element the user means. That is the closest `button`, `a`, `[role=button|link|checkbox|radio|tab|menuitem|option]`, `input[type=checkbox|radio|submit|button]`, `label` or `summary`, else the target itself. Clicks on text inputs, textareas and selects are ignored, because the typing or select carries the meaning.
- **`change`** on `input` (text-like types) and `textarea` emits a fill with the final value. `change` fires on blur, before the next click, so step order matches what the tester did.
- **`change`** on `select` emits a select with the chosen option's label.
- **`keydown`** of Enter, Tab or Escape on an element emits a press. On a text field, Enter first emits the field's pending fill, because the form may submit before `change` fires.
- **Password fields** (`type=password`, or `autocomplete` of `current-password` or `new-password`) send `{ sensitive: true }` with no value.
- **Unsupported events** (`input[type=file]` change, `window.open` / `target=_blank` clicks, interaction inside an iframe, `alert`/`confirm`/`prompt`) send a "not recorded yet" note.

Each event passes the element itself (as a handle, through `exposeBinding(..., { handle: true })`) and a **description**: tag, type, role (explicit, or implicit for common elements), accessible name, `data-testid`, its label's text, short text content, id, and a CSS path and XPath built in the page.

The accessible name comes from aria-labelledby, aria-label, `label[for]`, a wrapping label, `alt`, `title`, then text content. It is trimmed and capped at 80 characters.

The toolbar is fixed at the top right in an open shadow root with `:host { all: initial }`, so the application's CSS can't reach it. It is open, not closed, because Playwright, and so the tests, can't reach into a closed root. It ignores its own events. It shows "● Recording TC-n · 7 steps", or "Paused", and the latest "not recorded yet" note. Assert mode highlights the element under the pointer, and the click that picks an element is swallowed (`preventDefault` + `stopPropagation`). The script is re-injected on every navigation by `addInitScript`. The toolbar state (paused, step count) lives in the agent and is pushed back on each page load.

### Locators and elements (agent side)

For each event, the agent does three things in order:

1. **Existing elements first.** At start it loads `GET /api/v1/objectrepo/elements?application=<app>`. An existing element is reused when its first locator that resolves to exactly one element on the page resolves to the touched element.
2. **Otherwise, candidates in OR-02 order.**
   - `role` + name, when a role and a name are known.
   - `testId`.
   - `label`, for form fields.
   - `text`, for short static text under 50 characters, not inputs.
   - `css`: `#id` when the id looks stable (not mostly digits or a hash), else the CSS path.
   - `xpath`, the positional path, always last.

   Each candidate is verified with Playwright (`count() === 1` and the same node). The new element keeps up to 4 verified locators. With none verified, the recorder keeps the xpath alone and marks the step "fragile" in the terminal and the summary. The xpath always resolves at capture time.
3. **Naming.** The page is the PascalCase last non-numeric URL path segment ("/account/settings" → `Settings`, "/" → `Home`). The name is the PascalCase accessible name, then the label, testId, placeholder or tag ("Sign in" → `SignIn`, "Email" → `Email`). A name already used in this session by a different element, or already in the object repository, gets 2, 3, and so on. A name that doesn't match `^[A-Za-z][A-Za-z0-9_]*$` after cleaning becomes `<Tag><n>`.

The same touched element in one session (matched by its first verified locator) reuses its element.

### Steps

- The first step is `open: { url: '${env.baseUrl}<path of the start page>' }`. A later top-level navigation that comes from the address bar becomes another open step. The test is "no user event in the previous 1500 ms, and not a redirect".
- `click: { element }`, `fill: { element, value }`, `expect: { element, visible: true }` or `expect: { element, contains }`.
- Two new keywords (below): `select: { element, option }` and `press: { element, key }`.
- Consecutive fills of the same element collapse into the last one.
- **Secrets.** A sensitive fill becomes `${secret.<name>}`. The name is camelCase of the element name, for example `loginPassword`. Secret on the toolbar does the same to the last fill and drops its value.
- **Data.** Data on the toolbar asks for a column name in the toolbar, defaulting to camelCase of the element name. The last fill becomes `${data.<column>}`, and the typed value is kept only as a sample.

### Two new keywords (GR-7: additive)

| Keyword | Shape | Engine (Playwright) |
|---|---|---|
| `select` | `{ element, option }`; option is the visible label, may use references | `locator.selectOption({ label })` |
| `press` | `{ element, key }`; key is one of Enter, Tab, Escape | `locator.press(key)` |

Changes needed for the new keywords:
- automation-spec: schema, types, README and tests.
- The engine: interpreter, `ResolvedStep`, adapter capabilities and summaries.
- The orchestrator: `WEB_KEYWORDS`.

Old specs stay valid, because nothing is renamed or removed.

### Sign-in and saving

- **Device flow.** The agent calls `POST {keycloak}/realms/srckube/protocol/openid-connect/auth/device` with `client_id=mern-app`, which is public with device grant enabled in `keycloak-themes/realm/srckube-realm.json`. It opens `verification_uri_complete` in a short-lived browser window of its own, closed once the tester is signed in. The token is needed before the recording browser opens, because the start state is read from the API. It polls the token endpoint at the `interval` given, and refreshes the access token before it expires. The tester's own identity makes each save audited and checked by `authorize('write')`.
- **Configuration.** `--server <kong url>` (as for the agent), `--keycloak <url>` (default: `SRCKUBE_KEYCLOAK_URL`) and `--project <id>`, which is sent as `X-Project-Id`.
- **No interactive sign-in.** `SRCKUBE_ACCESS_TOKEN` skips the device flow. CI and the e2e use it, with a service token.
- **At start.** `GET /api/v1/automation/tests/TC-n` gives `baseVersion` (404 → 0), and loads existing elements. A 404 there only means there's no automated test yet. A test case that doesn't exist is reported when the version save returns 404, and the local file keeps the recording.
- **On Stop** (the toolbar, closing the browser, or Ctrl+C):
  1. Write `<output-dir>/TC-n.recording.json` first.
  2. POST each new element. On 409 for a name clash, take the next free suffix and retry once.
  3. POST the version with `baseVersion`.
  4. Print the version number, the save warnings, the "not recorded yet" list and the fragile steps.
- **A 409 on the version** means someone saved meanwhile. The recorder says so and points to the local file. It doesn't retry with a newer base.
- **`--no-save`** writes only the file.

### Built differently (rulings made during the build)

- **Events and elements.** Events reach the agent by value, so a page that navigates away straight after an action never loses it. The touched element waits in an in-page registry. The agent fetches it only from the frame and document that sent the event, matched by a per-document id. When it is already gone, as after a form submit, the page's own uniqueness checks from the moment of the event decide which candidates are kept. Holding the navigation instead was tried: Playwright's locators see an empty page while a navigation is held, so it deadlocked.
- **Fills.** A fill is sent when typing pauses (250 ms) and always before any other action.
- **Enter.** Enter's synthetic click (implicit form submission) is not recorded a second time.
- **Tab.** Tab is recorded only on elements that are not text fields.
- **Passwords.** A field that was ever a password stays a secret.
- **CSP.** The recording context bypasses the page's CSP, so the toolbar always renders.
- **Ctrl+C.** Playwright's signal handlers are off, so Ctrl+C saves.
- **Unsupported inputs.** Date, colour, range and rich-text inputs are noted as not recorded yet.

### Testing

- **Unit (jest, ts-jest).** steps.ts (coalescing, masking, Data/Secret, assertions, open detection), naming.ts, candidates.ts (from descriptions), save.ts (fake API: happy path, element 409 renamed, version 409, no-save), deviceLogin.ts (fake Keycloak: pending, slow_down, success, expired, refresh). Also the spec, engine and orchestrator tests for `select` and `press`.
- **Browser integration** (jest, headless Chromium, the login fixture extended with a "Remember me" select and an Enter-to-submit search box). A recording session runs headless and Playwright drives the page with real input events. The test covers:
  - the toolbar, clicked through the shadow root;
  - that the recorded spec equals the expected one;
  - that the password never appears in the events, the steps or the file;
  - that existing elements are reused;
  - that the recorded spec replays green with `runSpec` and the real `PlaywrightEngine`.
- **Live e2e** (`npm run e2e:record`, through Kong with a service token):
  1. Create a test case and one pre-existing element.
  2. Record headless on the login fixture, driven by Playwright.
  3. Save, and check the elements and version through the API: the existing element reused, the new ones created, the password nowhere.
  4. Queue the saved test by testCaseId and let the agent run it. It must pass.
  5. Clean up.

  The device flow gets one live check: Keycloak issues a device code for `mern-app`. It can't be completed headlessly without a person.

## Constraints

- TDD; additive schema only (GR-7); no history rewrites (GR-2).
- Every route stays `protect → scope → authorize`. The recorder adds no backend route.
- `playwright-core` stays pinned at 1.59.1. Only public APIs are used.
- The orchestrator stays out of production. automationService and objectRepo are deployed, but this slice changes neither.

## Left to the builder

- The exact implicit-role table and accessible-name details, beyond the order above.
- The toolbar's look, which should be small, readable and stay out of the way.
- The CSS-path and XPath algorithms, as long as each resolves uniquely at capture time.
- Terminal formatting.
- Calls made in this design, which the owner may override: CLI-only start for this slice; uploads, tabs, frames and dialogs deferred but surfaced; `select` and `press` added as keywords; device flow on `mern-app`; data samples kept local.
