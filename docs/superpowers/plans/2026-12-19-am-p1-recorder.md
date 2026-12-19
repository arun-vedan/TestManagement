# AM Phase 1 slice 3 — Recorder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `srckube-agent record TC-n --app <app> --url <base>` records a tester's clicks and typing into a srckube/v1 spec and its elements, and saves them through the slice-2 routes, so the test replays green through the orchestrator and the agent.

**Architecture:** An in-page script (addInitScript) captures events and draws a toolbar. It reports each event with its element through one `exposeBinding(..., { handle: true })`. The agent matches existing elements or builds and verifies new locators with Playwright, reduces the events to steps, and saves (local file → elements → version). Two additive keywords, `select` and `press`, go through spec, engine and orchestrator.

**Tech Stack:** TypeScript, playwright-core 1.59.1 (pinned), jest + ts-jest, axios; Node services in JS (automation-spec, orchestratorService).

**Spec:** `docs/superpowers/specs/2026-12-19-am-p1-recorder-design.md`

## Global Constraints

- TDD: watch each test fail before the code. Additive schema only (GR-7). No history rewrites (GR-2). Run `git diff --cached --stat` before each commit.
- playwright-core stays `1.59.1`. Use only public Playwright APIs.
- Locator strategies stay `role, testId, label, text, css, xpath`, in that preference order (OR-02). A new element keeps at most 4 locators. The element limit is 10.
- Element names match `^[A-Za-z][A-Za-z0-9_]*$` for both page and name.
- A typed password never leaves the page. It must not appear in the binding payload, the terminal, the local file or the server.
- Device flow: client `mern-app`, realm `srckube`. `SRCKUBE_ACCESS_TOKEN` skips it.
- **Design change (recorded in the design doc):** the toolbar uses an **open** shadow root with `:host { all: initial }`. Playwright can't reach into a closed root, and the tests must click the toolbar.

## Review Focus

1. A field typed into and then submitted with Enter: the fill must come before the press, even though `change` never fired. Test in Task 5.
2. Two elements with the same accessible name (two "Remove" buttons): the role locator is not unique, so it is dropped and the step still replays the right one. Test in Task 5.
3. A clickable `<div>` with no name, test id or label: xpath-only, reported as fragile, still replays. Test in Task 5.
4. The tester closes the browser window instead of pressing Stop: treat it as Stop, and the recording is saved, not lost. Test in Task 5.
5. A name clash at save time (someone created `Login.Email` meanwhile): rename to the next free suffix, rewrite the steps that use it, and save. Test in Task 6.

---

### Task 1: `select` and `press` in the spec (AM-02, additive)

**Files:**
- Modify: `backend/shared/automation-spec/schema.js`, `index.d.ts`, `README.md`
- Test: `backend/shared/automation-spec/__tests__/validate.test.js`

**Interfaces:** Produces the step shapes `{ select: { element, option } }` and `{ press: { element, key } }`. `key` is one of `Enter | Tab | Escape`. `option` is text and may hold references. `STEP_KEYWORDS` becomes `['open','click','fill','select','press','expect','apiRequest','expectValue']`.

- [ ] Update the keywords test to the 8-keyword list. Add tests:
  - `select needs element and option`: `{select:{element:'A.B'}}` gives an error at path `steps[0].select`.
  - `press takes only Enter, Tab or Escape`: `{press:{element:'A.B',key:'Space'}}` gives an error at path `steps[0].press.key`.
  - `select option may use a reference`: `${data.plan}` is valid.
- [ ] Run `npx jest`. Expect these tests to FAIL.
- [ ] Add both keywords to `STEP_KEYWORDS` (after `fill`), to the step schemas (`element` reuses the element pattern, `option` reuses `text`, `key: { enum: [...] }`, `additionalProperties: false`), to `index.d.ts` and to the README keyword list.
- [ ] Run `npx jest`. Expect all to PASS, then commit.

### Task 2: the engine runs `select` and `press`

**Files:**
- Modify: `automation/engine/src/types.ts`, `src/interpreter.ts`, `src/playwright/adapter.ts`, `fixtures/login-app/server.ts`
- Test: `automation/engine/test/playwright.test.ts`, `test/interpreter.test.ts`

**Interfaces:**
- `ResolvedStep` gains `{ keyword:'select'; element; option: string }` and `{ keyword:'press'; element; key: 'Enter'|'Tab'|'Escape' }`.
- The capabilities gain `keyword:select` and `keyword:press`.
- The summaries are `Select "<option>" in <element>` and `Press <key> in <element>`.

The login fixture gains:
- on the login form, `<label for="remember">Remember me for</label><select id="remember" name="remember"><option>1 day</option><option>30 days</option></select>`. The home page shows `Remembered for <value>` in `<p data-testid="remembered">`;
- on the home page, a search box `<input aria-label="Search" id="q">`. Enter in it shows `<p data-testid="results">Results for <q></p>`, from client script.

Existing fixture behaviour is unchanged.

- [ ] Tests:
  - The capabilities list test now expects the 6 keywords plus `screenshot`.
  - `select chooses an option by its label`: select "30 days", log in, expect `remembered` to contain "30 days".
  - `press Enter in the search box shows results`: fill Search with "shoes", press Enter, expect `results` to contain "Results for shoes".
  - An interpreter test: a spec using select and press resolves `${data.plan}` in the option, and records summaries exactly as above.
- [ ] Run `npm test`. Expect FAIL.
- [ ] Implement:
  - the fixture changes (pass `remember` through the POST);
  - the interpreter's `resolveStep` branches;
  - the adapter: `act(element,'selected',loc=>loc.selectOption({label}))` and `act(element,'pressed',loc=>loc.press(key))`;
  - the capabilities and summaries.
- [ ] Run `npm test` and `npx tsc --noEmit -p .`. Expect PASS, then commit.

### Task 3: the orchestrator accepts the new keywords

**Files:**
- Modify: `backend/orchestratorService/controllers/jobs.js` (`WEB_KEYWORDS`)
- Test: `backend/orchestratorService/__tests__/unit/jobs.test.js`

- [ ] Test `a spec with select and press queues`: an inline job whose spec adds `{select:{element:'Login.Email',option:'1 day'}}` and `{press:{element:'Login.Email',key:'Enter'}}` returns 201. Run it and see it fail with "cannot run on a web runner yet".
- [ ] Set `WEB_KEYWORDS = ['open','click','fill','select','press','expect']`. Run the unit suite and expect PASS. Commit.

### Task 4: the recorder's pure core: steps, names, candidates

**Files:**
- Create: `automation/agent/src/record/types.ts`, `steps.ts`, `naming.ts`, `candidates.ts`
- Test: `automation/agent/test/record/steps.test.ts`, `naming.test.ts`, `candidates.test.ts`

**Interfaces (Produces):**
```ts
// types.ts
export interface ElementDescription { tag: string; type?: string; role?: string; name?: string; testId?: string;
  label?: string; text?: string; id?: string; placeholder?: string; cssPath: string; xpath: string; }
export type Key = 'Enter' | 'Tab' | 'Escape';
export type Action =
  | { kind: 'open'; url: string }                       // absolute URL
  | { kind: 'click'; element: string }                  // element = "Page.Name"
  | { kind: 'fill'; element: string; value?: string; sensitive: boolean }
  | { kind: 'select'; element: string; option: string }
  | { kind: 'press'; element: string; key: Key }
  | { kind: 'assert'; element: string; visible?: true; contains?: string }
  | { kind: 'data'; column: string }                    // applies to the last fill
  | { kind: 'secret' }                                  // applies to the last fill
  | { kind: 'unsupported'; what: string };
export interface NewElement { page: string; name: string; locators: Locator[] } // Locator from the engine
// steps.ts
export class Recording {
  constructor(opts: { baseUrl: string });
  add(action: Action): string | null;      // one terminal line describing the change, or null
  spec(testCase: string, application: string): AutomationSpec;
  readonly samples: { column: string; value: string }[];
  readonly notes: string[];                // "not recorded yet: <what>"
  readonly stepCount: number;
  rename(from: string, to: string): void;  // rewrite element references (used by save)
}
// naming.ts
export function pageName(url: string): string;
export function baseName(d: ElementDescription): string;
export class NameBook { constructor(taken: string[]); claim(page: string, base: string): string } // returns "Page.Name"
export function camel(elementName: string): string;  // "Login.Password" -> "loginPassword"
// candidates.ts
export function candidates(d: ElementDescription): Locator[];
```

Rules (from the design):
- An `open` under baseUrl becomes `${env.baseUrl}<path+query>`; any other URL stays literal.
- Consecutive fills of the same element collapse into the last one.
- A sensitive fill becomes `${secret.<camel(element)>}` and keeps no value.
- `secret` turns the last fill into a secret and forgets its value. `data` turns it into `${data.<column>}` and pushes `{column, value}` to samples.
- `data` or `secret` with no fill before it gives the note "Data/Secret needs a typed value first" and changes nothing.
- `unsupported` pushes a note and adds no step.
- `assert` becomes an `expect` step.

Tests (each assertion exact):
- `steps`:
  - Open, fill Email, fill Email again, then click gives 3 steps, the fill holding the last value.
  - A sensitive fill on `Login.Password` gives value `${secret.loginPassword}`, and `JSON.stringify(rec)` doesn't contain the typed text. The test never passes it in.
  - `data` after a fill gives `${data.email}` and samples `[{column:'email',value:'ann@example.com'}]`.
  - `secret` after a fill gives `${secret.loginEmail}` and the value is gone from `JSON.stringify(rec)`.
  - `data` first gives a note and no change.
  - `unsupported` gives the note `not recorded yet: file upload`.
  - `rename('Login.Email','Login.Email2')` rewrites every step.
  - `open https://other.test/x` stays literal.
  - `spec()` passes `validateSpec`.
- `naming`:
  - `pageName('https://a.test/account/settings?x=1')` → `Settings`; `/` → `Home`; `/orders/123` → `Orders`; `/sign-in` → `SignIn`.
  - `baseName` for name "Sign in" → `SignIn`. With no name, the label "E-mail address" → `EMailAddress`. Then testId `save-btn` → `SaveBtn`. Then the placeholder. Then the tag, `Div`.
  - A base starting with a digit gets the tag in front (`Button1Click`).
  - NameBook: `claim('Login','Email')` with `Login.Email` taken → `Login.Email2`, then `Login.Email3`.
  - `camel('Login.Password')` → `loginPassword`.
- `candidates`:
  - A button with name "Sign in" and id `submit` gives `[{role:'button',name:'Sign in'}, {css:'#submit'}, {xpath}]`, in that order.
  - An input with label "Email" and testId `email` gives `testId` before `label`.
  - A short text `<span>` gives a `text` locator. Text of 50 or more characters gives none.
  - An id like `a8f3c9e1b2` or `12345` is not used as css (the cssPath is used instead).
  - The xpath is always last.
- [ ] Write the three test files. Run `npx jest test/record` and expect FAIL (modules missing).
- [ ] Implement the four files. Run the tests and expect PASS. Run `npx tsc --noEmit -p .`. Commit.

### Task 5: in-page recorder and session (RC-01, RC-02, RC-03)

**Files:**
- Create: `automation/agent/src/record/page/recorder.ts`, `src/record/verify.ts`, `src/record/session.ts`
- Modify: `automation/agent/package.json` (add the dependency `"playwright-core": "1.59.1"`)
- Test: `automation/agent/test/record/session.test.ts` (headless Chromium, login fixture, jest timeout 120 s)

**Interfaces:**
```ts
// page/recorder.ts — runs in the browser; must be self-contained (no imports, no closures over module scope)
export function installRecorder(): void;
//   calls window.__srckubeRecord({ el: Element | null, event: PageEvent }) — one object, sent as a handle
//   PageEvent = { kind:'click'|'fill'|'select'|'press'|'assert'|'unsupported'|'data'|'secret'|'stop'|'pause'|'resume';
//                 desc?: ElementDescription; value?: string; sensitive?: boolean; option?: string; key?: Key;
//                 visible?: true; contains?: string; column?: string; what?: string }
//   window.__srckubeToolbar(state: { testCaseId: string; steps: number; paused: boolean; note?: string })
//   toolbar host: <div id="srckube-recorder"> with an OPEN shadow root; buttons have data-action=
//   assert | pause | data | secret | stop; assert mode then shows buttons data-action=visible | contains,
//   and an <input data-field="contains"> prefilled with the element's text; data shows <input data-field="column">
//   + data-action=ok.
// verify.ts
export function verifiedLocators(page: Page, target: ElementHandle, cands: Locator[], max?: number): Promise<Locator[]>;
export function matchExisting(page: Page, target: ElementHandle, existing: ResolvedElement[]): Promise<ResolvedElement | undefined>;
// session.ts
export interface SessionResult { spec: AutomationSpec; newElements: NewElement[]; samples: Recording['samples'];
  notes: string[]; fragile: string[] }
export class RecordingSession {
  constructor(opts: { testCaseId: string; application: string; baseUrl: string; startUrl?: string;
    existing: ResolvedElement[]; headless: boolean; log: (line: string) => void });
  start(): Promise<Page>;          // launches Chromium, installs recorder, opens startUrl ?? baseUrl
  readonly done: Promise<void>;    // resolves on toolbar Stop, browser/page close, or stop()
  stop(): Promise<void>;
  result(): SessionResult;
}
```

Behaviour notes:
- Toolbar events (data, secret, pause, resume, stop) carry `el: null`.
- `verifiedLocators` keeps a locator when `count()===1` and `page.evaluate(([a,b])=>a===b,[resolved,target])`.
- The session first tries `matchExisting`. Otherwise it uses `candidates` → `verifiedLocators`. When none verify, it keeps the xpath and adds `Page.Name` to `fragile`.
- The same element touched twice reuses the name it got the first time. The test is that its first verified locator resolves to the target.
- The session ignores events while paused, except resume and stop.
- Address-bar navigation: the main frame navigates with no binding event in the previous 1500 ms → `open`. The first navigation is the start `open`.
- Binding errors when the page navigates mid-event (`Execution context was destroyed`) are caught: the step is skipped, and the note "missed one action while the page was changing" is added.

Tests (drive the page with Playwright: `page.fill`, `page.selectOption`, `page.press`, `page.click`; toolbar via `page.click('#srckube-recorder >> [data-action=assert]')`):
- [ ] `records a login with a select, a secret and an assertion`.
  - Start with existing `[Login.Email {label:'Email'}]` at `/login`. Fill Email, fill Password, select "30 days", click "Sign in". Toolbar Assert, click the banner, then contains (prefilled `Welcome, ann@example.com`). Stop.
  - `result().spec.steps` equal exactly:
    1. open `${env.baseUrl}/login`
    2. fill Login.Email `ann@example.com`
    3. fill Login.Password `${secret.loginPassword}`
    4. select Login.RememberMeFor "30 days"
    5. click Login.SignIn
    6. expect Home.Banner contains `Welcome, ann@example.com`
  - `newElements` names are `[Login.Password, Login.RememberMeFor, Login.SignIn, Home.Banner]`. Login.Email is reused, not new. Each new element has a verified first locator: `label Password`; `label Remember me for`; `role button "Sign in"`; `testId banner`.
  - The password text (`pw-123`) appears nowhere in the logged lines or in `JSON.stringify(result())`.
- [ ] `the recorded spec replays green`: run `runSpec` with `PlaywrightEngine` on `result().spec`, using elements existing + new, context env baseUrl and secret loginPassword. Expect status `passed`.
- [ ] `Enter on a field records its fill first` (Review Focus 1): on home, fill Search "shoes", press Enter (no blur). The steps end with fill Home.Search "shoes", then press Home.Search Enter.
- [ ] `duplicate names fall back to a unique locator` (Review Focus 2): a fixture page `/dupes` with two `<button>Remove</button>`. Click the second. The element's locators don't include a role locator, and replaying it clicks the second (the page shows "removed 2").
- [ ] `a nameless div is fragile but replays` (Review Focus 3): fixture page `/dupes` has `<div onclick=...>` with no text. The element's only locator is xpath, and `fragile` has its name.
- [ ] `closing the browser ends the session with what was recorded` (Review Focus 4): fill Email, then `browser.close()` from the test via `page.context().browser()`. `done` resolves, and the spec has 2 steps.
- [ ] `Data turns the last fill into a column`: fill Email, toolbar data, column input `email`, ok. The step value is `${data.email}` and samples hold the address.
- [ ] `pause stops capturing`: pause, click "Sign in", resume. That click is not recorded.
- [ ] `an upload is noted, not recorded`: fixture `/dupes` has `<input type=file>`. Set files. Notes contain `not recorded yet: file upload` and no step is added.
- [ ] Run `npx jest test/record/session.test.ts` and expect FAIL. Then implement `recorder.ts`, `verify.ts` and `session.ts`, adding the `/dupes` page to the fixture, until all pass. Then run `npm test` and `npx tsc --noEmit -p .`. Commit.

### Task 6: saving and sign-in

**Files:**
- Create: `automation/agent/src/record/save.ts`, `src/record/deviceLogin.ts`
- Test: `automation/agent/test/record/save.test.ts`, `test/record/deviceLogin.test.ts`

**Interfaces:**
```ts
// save.ts
export interface Api { get(path: string): Promise<{ status: number; data: any }>; post(path: string, body: unknown): Promise<{ status: number; data: any }> }
export function startState(api: Api, testCaseId: string, application: string): Promise<{ baseVersion: number; existing: ResolvedElement[] }>;
//   GET /api/v1/automation/tests/TC-n (404 → 0; other non-200 → throw "Could not read TC-n: <status>")
//   GET /api/v1/objectrepo/elements?application=<app> → existing as { name: "Page.Name", locators }
export interface SaveOutcome { file: string; version?: number; warnings: string[]; renamed: Record<string, string>; conflict?: number }
export function saveRecording(api: Api, opts: { testCaseId: string; application: string; baseVersion: number;
  recording: Recording; result: SessionResult; outputDir: string; noSave: boolean }): Promise<SaveOutcome>;
//   writes <outputDir>/TC-n.recording.json = { spec, newElements, samples, notes, fragile } (mode 0600) BEFORE any POST
//   POST /api/v1/objectrepo/elements { application, page, name, locators } per new element;
//   409 → claim next suffix, recording.rename(old,new), retry once; still failing → throw with the server's message
//   POST /api/v1/automation/tests/TC-n/versions { spec, baseVersion }; 409 → conflict = current version from message, no retry
//   the file is rewritten after renames so it matches what was saved
// deviceLogin.ts
export interface TokenSource { token(): Promise<string> }
export function staticToken(token: string): TokenSource;
export function deviceLogin(opts: { keycloakUrl: string; realm?: string; clientId?: string;
  post: (url: string, form: Record<string, string>) => Promise<{ status: number; data: any }>;
  open: (url: string) => Promise<void>; sleep?: (ms: number) => Promise<void>; now?: () => number }): Promise<TokenSource>;
//   POST {kc}/realms/{realm}/protocol/openid-connect/auth/device {client_id}
//   open(verification_uri_complete); poll .../token {grant_type:'urn:ietf:params:oauth:grant-type:device_code', device_code, client_id}
//   every `interval` s; authorization_pending → keep polling; slow_down → interval += 5; expired_token/access_denied → throw
//   token() refreshes with refresh_token when the access token has < 30 s left
```

- [ ] save tests (fake Api records calls):
  - The happy path calls exactly the elements POSTs, then the version POST with `baseVersion: 3`, and the file exists before the first POST (checked in the fake POST).
  - An element 409 renames `Login.Email` to `Login.Email2` in the version body.
  - A version 409 sets `conflict` and makes no further calls.
  - `noSave` writes the file and makes zero POSTs.
  - startState: a 404 gives baseVersion 0, and a 500 throws "Could not read TC-9: 500".
  - A version 404 (no such test case) throws the server's message. The file is still written.
  - The file holds no password: the test passes a sensitive fill.
- [ ] deviceLogin tests (fake post and clock):
  - pending, pending, then success gives a token; `open` was called with `verification_uri_complete`.
  - slow_down increases the wait by 5 s.
  - expired_token throws "The sign-in code expired; run record again".
  - `token()` after expiry posts a refresh and returns the new token.
- [ ] Run and see FAIL. Implement. Run and see PASS. Commit.

### Task 7: the `record` command

**Files:**
- Create: `automation/agent/src/record/command.ts`
- Modify: `automation/agent/src/cli.ts` (dispatch `record` when `argv[0]==='record'`), `automation/agent/README.md`
- Test: `automation/agent/test/record/command.test.ts`

**Interfaces:**
```ts
export interface RecordConfig { testCaseId: string; application: string; url: string; server: string; project: string;
  keycloak?: string; outputDir: string; noSave: boolean; headless: boolean }
export const RECORD_USAGE: string;
export function parseRecordArgs(argv: string[], env: NodeJS.ProcessEnv, home: string): RecordConfig; // throws ConfigError
export function runRecord(config: RecordConfig, deps: { tokens: TokenSource; log: (l: string) => void }): Promise<number>;
```

Defaults and rules:
- `project` defaults to `env.SRCKUBE_PROJECT ?? '1'`. `keycloak` defaults to `env.SRCKUBE_KEYCLOAK_URL`.
- `outputDir` defaults to `~/.srckube/agent/recordings`.
- The test case must match `^TC-[0-9]+$`, and `--url` must be `http(s)`. `--server` and `--app` are required.
- Without `SRCKUBE_ACCESS_TOKEN` and without a keycloak URL, the command fails: "Set --keycloak or SRCKUBE_KEYCLOAK_URL so you can sign in".

Exit codes: 0 saved or `--no-save`, 2 version conflict, 1 other failure, 64 usage.

- [ ] Tests for `parseRecordArgs`:
  - All flags are parsed.
  - A missing `--app` is an error naming `--app`.
  - A bad test case id is an error.
  - A `--url` of `ftp:` is an error.
  - The defaults are as above.
  - `runRecord` with a fake `RecordingSession` factory: Ctrl+C (calling stop) still saves.
- [ ] Run, fail, implement, pass. Then the manual smoke check: `npm start -- record --help` prints the usage. Update the README with a "Recording a test" section. Commit.

### Task 8: live proof

**Files:**
- Create: `automation/agent/e2e/record-replay.ts`, and the script `"e2e:record": "ts-node --transpile-only e2e/record-replay.ts"` (with the prebuild of the engine, like `pree2e`)

The flow, through Kong, with a service token as `staticToken`:
1. Create a test case, and the element `Login.Email {label Email}` in a fresh application.
2. Start the login fixture. Run `startState`, then a headless `RecordingSession`. Drive it as in Task 5's first test, and also mark Email as Data `email`.
3. Stop, then `saveRecording`.
4. Read back through the API. The version is 1. The steps equal the expected list, with `${data.email}` and `${secret.loginPassword}`. Exactly 4 elements were created and Login.Email was not. The password appears in nothing read back.
5. Register a runner, queue the job by testCaseId with env baseUrl and data email, and run the agent in-process with `SRCKUBE_SECRET_LOGINPASSWORD`. The job passes, with 6 steps.
6. Clean up everything. Exit 1 on any failure.

- [ ] Device flow live check (part of the script): POST `auth/device` for `mern-app` on `http://localhost:8080` returns 200 with a `user_code`. The script doesn't complete the sign-in.
- [ ] Container swap, as in slice 2, announced to peers:
  - Build the orchestrator, automationservice and objectrepo images (the orchestrator gets the new keywords).
  - Recreate from the worktree compose with main's `.env`, and hot-load the branch kong.yml.
- [ ] Run the live suites of automationService, objectRepo and the orchestrator with `.env.test` and main's `backend/.env` loaded. Then run `npm run e2e:record` and `npm run e2e -- --stored --runs 20 --cancel-one`.
- [ ] Restore the `:main-bak` images, remove the orchestrator, and hot-load main's kong.yml. The 68-path probe must equal the baseline. Announce that it's done.
- [ ] Commit the e2e script. Then the final whole-branch review (one fresh reviewer, most capable model), fix what it finds, push, and write the PR body.
