# Automation Phase 1: the first authoring screens ("no-code first")

**Status:** on 2026-12-25 the owner chose the approach: "Tab + full editor". Stacked on `feat/am-rs01-automation-results`.
**Requirements** (https://claude.ai/artifact/RwWe7YW6eH8y9TrqdtrfGp):
- AD-02 plain-language keyword steps with typed parameters;
- AD-03 elements picked by name from the object repository;
- AD-06 and AD-07: the assertions and waits the spec supports today (see Rulings);
- AD-11 save a new version; AD-12 lint before a run;
- PB-01 run on an environment and watch each step, light version: status per step, not a highlighted visible browser;
- RS-02 past automated results for the case, with their steps.

## Why
The backend can store, version, queue and record keyword tests. No screen uses any of it, so only someone who can write JSON against the API can automate a test. This slice gives a tester who doesn't code the whole loop on the test case they already work in: read the test, change it, save it, run it, see what happened.

**Success:** a contributor opens a test case and goes to Automation. They add "Fill Login.Email with ${env.user}" by picking the element from a list and save it as version 2, seeing the "no assertion" warning on the way. They run it on an environment and watch each step turn green or red. The result then appears under past results. A viewer sees the same test and results with no Edit or Run controls.

## Goals
1. **An Automation tab** on a saved test case (not on a draft, which has no TestCaseId yet):
   - the latest version's steps as sentences;
   - a version picker that shows any older version read-only, with "Restore into editor";
   - Run, and past results.
2. **A full-screen step editor** (dialog):
   - steps on the left as editable rows: a keyword picker plus typed fields for that keyword;
   - an element picker with type-ahead, grouped by page;
   - lint and the save result on the right.
   - Rows can be added, moved up and down, and deleted.
3. **Save** posts `{ spec, baseVersion }` to `POST /api/v1/automation/tests/:testCaseId/versions`:
   - the server's warnings are shown after the save;
   - its field errors are shown against their step;
   - a 409 says someone else saved and offers a reload.
4. **Lint** (AD-12), computed in the browser as the steps change, never blocking a save:
   - elements not in the object repository for the test's application;
   - unbound references: `${env.x}` and `${secret.x}` that the chosen environment doesn't define (`baseUrl` comes from its URL), `${data.x}` (runs from the editor carry no data row yet, PB-06), and `${vars.x}` that no earlier step saves;
   - no assertion (no `expect` or `expectValue` step);
   - empty required fields.
5. **Run** (PB-01 light):
   - pick an environment (or none);
   - queue `{ testCaseId, version, environmentId? }`;
   - poll the job every second while it is queued or running;
   - show each spec step as waiting, running, passed or failed with duration and error, plus the job's own status and error;
   - Cancel while queued or running.
6. **Past results** (RS-02):
   - a new read route lists this case's automated rows across runs, newest first;
   - each row shows status, version, environment, when, duration and run name, and expands to its steps.
   - After a run finishes, the list refreshes until that job's row arrives (the result travels through the stream, so it lags the job by a moment).
7. **Permissions**, from the shared role table:
   - viewing needs `read`;
   - Edit, Restore and Save need `author_automation`;
   - Run and Cancel need `run_automation`;
   - a protected environment is disabled in the picker without `run_protected_environments`, with the reason shown.
   - Controls a role can't use are hidden; the protected environment is disabled rather than hidden, so the user knows it exists.

## Non-goals (from the brief)
- Step groups (AD-05).
- Control flow and the code or YAML view (Phase 2).
- RC-05 and a Record button.
- API steps on runners: the editor doesn't author `apiRequest` or `expectValue`.
- Suites, CI and evidence storage.
- Creating or editing elements: the object repository screen is its own slice.
- Choosing the browser, the dataset row or a named run when running. The job takes the defaults: chromium, no data, its own run.

## Anti-goals
- A save that silently replaces someone else's version: baseVersion and the 409 already guard this, and the UI must surface it.
- The UI showing a control as usable when the server will refuse it, for the roles in the table.
- A stored test losing steps the editor can't edit. API steps are shown read-only and saved unchanged.
- Polling that never stops: it stops on a finished status, on closing the tab, and on an error.
- Secret values on screen: the UI only ever sees secret names.

## Approaches (the owner chose A)
- **A. Tab + full editor (chosen).** The tab is for reading and running, and a full-screen dialog is for editing. The editor has room for steps beside the picker and lint, and a non-technical tester isn't editing in a cramped split pane. It costs one extra click to start editing.
- B. Everything inline in the tab. No mode switch, but the workbench detail pane is narrow, and the steps, lint and live run compete for space.
- C. Its own Automation module in the rail. Room for suites later, but it moves away from "on a test case" and duplicates navigation.

## Design

### Backend: one read route (testPlanExecutionService)
`GET /api/v1/testexecution/automation-results?testCaseId=TC-12&limit=20`
- The chain is `keycloak.protect() → requireProjectScope() → authorize('read')`.
- It is mounted before `/:id`.
- `testCaseId` must match `^TC-[0-9]+$` (400 otherwise). `limit` defaults to 20, and values outside 1–100 become 20.
- An aggregate scoped to the project:
  1. match runs with that test case;
  2. unwind `TestCases`;
  3. keep rows with that `TestCaseId` and an `automationJobId`;
  4. sort by `finishedAt`, then `startedAt`, newest first, and limit.
- It returns `{ runId (_id), runName (TestExecutionId), source, testCaseId, status (TestStatus), automationJobId, automationVersion, environmentName, runnerId, browser, startedAt, finishedAt, durationMs, errorMessage, automationSteps }`.
- Why a route: a dotted query key (`TestCases.TestCaseId`) is deleted by the security stack, so the list route would return every run.
- The pipeline and the row mapping are pure functions (`lib/automationResults.js`), unit-tested. The route is live-tested through Kong, including tenant isolation.
- testPlanExecutionService is deployed, so this route goes live on merge. It is read-only, and it is scoped and authorized like the other read routes.

### Frontend
| File | Holds |
|---|---|
| `api/automationApi.ts` | Typed calls: versions (list, get one, save), elements (list by application), jobs (queue, get, cancel), runners (list), run-environments (list), automation results. Each unwraps `data`. |
| `automation/spec.ts` | The spec's types, mirrored by hand from `backend/shared/automation-spec` (the CRA build can't import across the package boundary, the same rule as `permissions.ts`); the editable keywords; a blank step per keyword; `describeStep(step)` → the sentence. |
| `automation/lint.ts` | `lintSpec(spec, { elementNames, environment })` → `[{ stepIndex?, message }]`. Pure. |
| `Components/automation/AutomationTab.tsx` | The tab: header with version picker, Edit and Restore; the step sentences; RunPanel; AutomationResults. Empty state: "No automated test yet" plus "Create automated test" for authors. |
| `Components/automation/StepEditorDialog.tsx` | Full-screen dialog: application field (type-ahead over applications that have elements), step rows, ElementPicker, lint list, Save. |
| `Components/automation/ElementPicker.tsx` | MUI Autocomplete over the application's elements, grouped by page, labelled `Page.Name`. Free text is refused: AD-03 says steps name existing elements. A name not in the list (an element deleted since) stays visible and is linted. |
| `Components/automation/RunPanel.tsx` | Environment select, runner availability, Run, the live step list, Cancel. |
| `Components/automation/AutomationResults.tsx` | Past results, expandable to steps. |
| `workbench/detail/modules/TestCaseDetail.tsx` | Adds the Automation tab to the saved case's tabs. |

**Sentences** (`describeStep`):
- Open {url}
- Click {element}
- Fill {element} with "{value}"
- Select "{option}" in {element}
- Press {key} in {element}
- Expect {element} to be visible
- Expect {element} to contain "{text}"
- Call {method} {url} (API step)
- Expect {of} … (API check)

**Editor fields per keyword:**
- open: url;
- click: element;
- fill: element, value (may be empty);
- select: element, option;
- press: element, key (Enter, Tab or Escape);
- expect: element, plus a check (is visible / contains), with text when it is "contains".

The editor shows one line: "Steps wait automatically for their element to be ready." Changing a row's keyword keeps the element when the new keyword also has one.

**Runner availability:**
- `GET /api/v1/runners`. "Ready" means at least one runner is `online` and was seen in the last 2 minutes. Otherwise the panel says "No runner is online: start the srckube agent on a machine that can reach the app". Run stays enabled, because the job waits in the queue.
- If the runners call fails with a network error, 404, 502 or 503, the panel says "Automated runs aren't available on this server yet" and hides Run. This is production today, because the orchestrator isn't deployed there.

**Environments:**
- The list comes from `getEnvironments()` (releaseService), joined to `GET /api/v1/run-environments` for `protected` and the variable and secret names that lint uses.
- If run-environments is unavailable, environments are listed as unprotected. The server still refuses a protected run with 403, and the panel shows that message.

**Errors:** every failed call shows the server's `error` message (falling back to "Something went wrong"), never a raw stack.

### Testing
- **Unit, frontend (jest + RTL, API mocked as in the datasets components):**
  - `spec.ts`: every sentence; blank steps; keyword switching.
  - `lint.ts`: each rule, including `baseUrl` from the URL, secrets and variables by name, `vars` saved by an earlier step only, and no-assertion.
  - `automationApi.ts`: methods and URLs.
  - The components:
    - empty state;
    - permissions per role (viewer sees no Edit or Run; contributor sees both; protected environment disabled for a contributor);
    - editor adds, edits, moves and deletes steps and saves `{ spec, baseVersion }`;
    - server warnings and field errors shown; a 409 shown with reload;
    - API steps kept on save;
    - run polls until finished and shows step statuses; Cancel;
    - "not available" when runners 503s;
    - results expand to steps.
  - An axe check on the tab and the editor.
- **Unit, backend:** the pipeline builder and the row mapper.
- **Live, through Kong:** the results route, after a real queued, claimed and completed stored-test job. The row arrives with its steps, a project-B user sees nothing, and a bad testCaseId gives 400.
- **e2e:** `npm run e2e -- --stored --runs 20 --cancel-one` and `npm run e2e:record` stay green and leave no runs behind.
- **Browser check:** the branch frontend against the swapped stack. Open a test case, create an automated test with the picker, save, run with a local agent, watch the steps, and see the result appear. Screenshots go in the scratchpad.

## Rulings (mine, for the owner to check)
1. **Assertions and waits are limited to what the spec has:** `expect` visible / contains, and auto-wait. AD-06's value, attribute, count, URL and title checks, and AD-07's explicit waits, need additive spec keywords (AM-02) and engine work: a later slice.
2. **API steps are read-only in the editor**, kept on save, and can be moved or deleted. Authoring them comes with API steps on runners.
3. **The picker refuses free-text element names.** There is no element authoring in this slice: the recorder creates elements.
4. **Run uses defaults:** chromium, no data row, a run of its own. So a test using `${data.x}` is linted as unbound.
5. **Live status is polled every second**, not pushed. Fine for one person watching one test. A push channel can come with suites.
6. **Run is hidden in production** until the orchestrator is deployed, with a message saying so.

## Left to the builder
Exact layout, icons, test names, message copy beyond that quoted here, and how the dialog's state is held.

## Changes after the whole-branch review (2026-12-25)
- **Unsaved steps are never lost silently.** Escape no longer closes the editor. Cancel and Close ask "Discard your changes?" when anything changed.
- **Cached lists are per project.** The runners, environments, run settings and elements queries are keyed by the current project. Switching project is client-side, so an unkeyed cache showed the previous project's lists.
- **A job's steps are labelled from the job's own spec.** Changing or saving a version during a run no longer relabels the job's steps. The status line names the version the job runs.
- Smaller fixes:
  - Results are only awaited from a job that started.
  - A failed reload is reported inside the editor.
  - Server field errors clear when steps are added, moved or deleted.
  - Lint skips the element check until an application is chosen, and reports a repeated reference once per step.
