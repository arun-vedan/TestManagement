# Automation authoring screens (Phase 1, no-code first) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Automation tab on a saved test case: read versions, edit keyword steps in a full-screen editor with an element picker and lint, save, run on an environment with live step status, and see past automated results.

**Architecture:** One read route in testPlanExecutionService. The rest is frontend: a typed API module, two pure modules (`spec.ts`, `lint.ts`) and four components, wired into TestCaseDetail's saved-case tabs. Live status is react-query polling of `GET /api/v1/jobs/:jobId`.

**Tech Stack:** React 18, MUI 5, @tanstack/react-query 5, jest + RTL + jest-axe (CRA/craco); Express + Mongoose 5 (backend).

**Spec:** `docs/superpowers/specs/2026-12-25-am-p1-authoring-ui-design.md`

## Global Constraints
- Permissions: read to view; `author_automation` to edit, restore and save; `run_automation` to run and cancel; `run_protected_environments` for protected environments (disabled, with the reason shown).
- The editor offers the keywords open, click, fill, select, press and expect (visible or contains). apiRequest and expectValue are read-only and kept on save.
- Save body `{ spec, baseVersion }`, where baseVersion is the latest version, or 0 when there is none.
- Copy as fixed by the spec:
  - "No automated test yet"
  - "Steps wait automatically for their element to be ready."
  - "No runner is online: start the srckube agent on a machine that can reach the app"
  - "Automated runs aren't available on this server yet"
- Polling every 1000 ms while the job is queued or running.
- TDD: watch each test fail first. Commit only your own files (`git diff --cached --stat` first).

## Review Focus
1. A stored test holding an API step: it shows read-only and survives a save unchanged (test in Task 5).
2. The orchestrator is absent (runners call answers 503 or fails on the network): Run is hidden and the message is shown (test in Task 6).
3. Someone else saved meanwhile (409): the message is shown, plus Reload, and the editor keeps the user's steps (test in Task 5).
4. The job ends in `error` (stale) or `cancelled`: polling stops and the job error is shown (test in Task 6).
5. An element named by a step was deleted from the repository: the name stays visible and is linted (tests in Tasks 3 and 5).

---

### Task 1: Results read route (testPlanExecutionService)
**Files:**
- Create: `backend/testPlanExecutionService/lib/automationResults.js`
- Test: `backend/testPlanExecutionService/__tests__/unit/automationResults.test.js`
- Modify: `controllers/testexecution.js` (add `getAutomationResults`), `routes/testexecution.js` (mount `/automation-results` before `/:id`), `openapi.yaml`
- Live test: `backend/orchestratorService/__tests__/results.api.test.js` (extend)

**Produces:** `GET /api/v1/testexecution/automation-results?testCaseId=TC-n&limit=` → `{ success, count, data: AutomationResult[] }`, with AutomationResult = `{ runId, runName, source, testCaseId, status, automationJobId, automationVersion, environmentName, runnerId, browser, startedAt, finishedAt, durationMs, errorMessage, automationSteps }`.

- [ ] Unit tests:
  - `parseQuery({testCaseId:'TC-12'})` → `{testCaseId:'TC-12', limit:20}`;
  - `parseQuery({testCaseId:'x'})` → error 'testCaseId must be a test case id such as TC-12';
  - limit '0', '101' and 'abc' all give 20, and '5' gives 5;
  - `buildPipeline(7,'TC-12',20)`:
    - the first stage is `$match {projectId:7, 'TestCases.TestCaseId':'TC-12'}`;
    - after `$unwind` there is a `$match` on `TestCases.TestCaseId` plus `TestCases.automationJobId: {$exists:true}`;
    - then `$sort {'TestCases.finishedAt':-1,'TestCases.startedAt':-1}` and `$limit 20`;
  - `toResult(doc)` maps every field, `status` from `TestStatus`.
- [ ] Run and watch them fail (module missing). Implement. Watch them pass (jest, with NODE_PATH set to the main checkout's node_modules).
- [ ] Controller and route. Live test after a completed own-run job:
  - the route returns the job's row with `automationSteps.length === 2` and the right `automationVersion`;
  - a project-B member gets `count 0`;
  - `testCaseId=bad` gives 400.
- [ ] Commit `feat(RS-02): read a test case's automated results`.

### Task 2: automationApi + spec.ts
**Files:**
- Create: `frontend/src/api/automationApi.ts`, `frontend/src/automation/spec.ts`
- Tests: `frontend/src/api/__tests__/automationApi.test.ts`, `frontend/src/automation/__tests__/spec.test.ts`

**Produces:**
- `automationApi.ts`:
  - `listVersions(tc)`: GET `/api/v1/automation/tests/${tc}/versions`;
  - `getVersion(tc, v)`: GET `.../versions/${v}`;
  - `saveVersion(tc, spec, baseVersion)`: POST `.../versions`, returns `{data, warnings}`;
  - `listElements(application?)`: GET `/api/v1/objectrepo/elements` with params `{application}`;
  - `queueJob({testCaseId, version, environmentId?})`: POST `/api/v1/jobs`;
  - `getJob(id)`: GET `/api/v1/jobs/${id}`;
  - `cancelJob(id)`: POST `/api/v1/jobs/${id}/cancel`;
  - `listRunners()`: GET `/api/v1/runners`;
  - `listRunEnvironments()`: GET `/api/v1/run-environments`;
  - `getAutomationResults(tc)`: GET `/api/v1/testexecution/automation-results`, params `{testCaseId: tc}`;
  - `errorMessage(err): string` returns response.data.error, else 'Something went wrong';
  - `isUnavailable(err): boolean`: no response, or status 404, 502 or 503;
  - types `TestVersion`, `TestVersionSummary`, `Element`, `Job`, `JobStep`, `Runner`, `RunEnvironmentSettings`, `AutomationResult`.
- `spec.ts`:
  - types `Step`, `AutomationSpec`;
  - `EDITABLE_KEYWORDS = ['open','click','fill','select','press','expect']`;
  - `stepKeyword(step)`;
  - `isEditable(step)`;
  - `blankStep(keyword)`;
  - `switchKeyword(step, keyword)`, which keeps the element when both keywords have one;
  - `describeStep(step): string` with the sentences of the spec;
  - `stepElement(step): string | undefined`.

- [ ] Tests: each API function's method, URL and params; the unwrapping; errorMessage; isUnavailable. Each sentence, blankStep per keyword, switchKeyword keeps the element (click→fill gives `{fill:{element, value:''}}`) and drops it toward open.
- [ ] Fail, implement, pass. Commit `feat(AD-02): automation API client and plain-language steps`.

### Task 3: lint.ts
**Files:** Create `frontend/src/automation/lint.ts`, test `frontend/src/automation/__tests__/lint.test.ts`.

**Produces:**
- `lintSpec(spec, ctx: { elementNames: string[] | null; environment: { url?: string; variables: string[]; secrets: string[] } | null }): LintWarning[]`;
- `LintWarning = { stepIndex?: number; message: string }`.

The warnings:
- an unknown element: "Step N: Login.Email is not in the object repository for {app}"; skipped when elementNames is null;
- `${env.x}` with no such variable: "Step N: ${env.x} has no value in {env name|the chosen environment}"; with no environment, "Step N: ${env.x} needs an environment"; baseUrl is bound when the URL is set;
- `${secret.x}`: the same against the secret names;
- `${data.x}`: "Step N: ${data.x} has no value: runs from here carry no data row yet";
- `${vars.x}` with no earlier apiRequest saving x: "Step N: ${vars.x} is not saved by an earlier step";
- no assertion: "The test has no assertion (an Expect step)";
- an empty required field: "Step N: {field} is empty".

- [ ] Tests, one per rule, plus a clean spec giving []. Fail, implement (scan strings with the same `${ns.name}` rule as references.js, skipping `$${`), pass. Commit `feat(AD-12): lint steps before a run`.

### Task 4: ElementPicker
**Files:** Create `frontend/src/Components/automation/ElementPicker.tsx`, test `__tests__/ElementPicker.test.tsx`.

**Produces:** `<ElementPicker elements={Element[]} value={string} onChange={(name)=>void} label? error? />`, an Autocomplete grouped by page, label `page.name`, with no free text. A value that isn't in the list still shows (added as an extra option).

- [ ] Tests: typing filters; picking calls onChange('Login.Email'); a value missing from the list is shown. Fail, implement, pass. Commit.

### Task 5: StepEditorDialog
**Files:** Create `frontend/src/Components/automation/StepEditorDialog.tsx`, test `__tests__/StepEditorDialog.test.tsx` (plus an a11y test).

**Consumes:** Tasks 2–4.

**Produces:** `<StepEditorDialog open testCaseId initialSpec={AutomationSpec|null} baseVersion={number} environment={LintEnv|null} onClose onSaved={(v: TestVersion, warnings: string[])=>void} />`.

- [ ] Tests:
  - a new test starts with one open step and an empty application, and Save is disabled until the application is set;
  - adding a step, changing its keyword, picking an element, moving it up and deleting it all reflect in the payload;
  - Save calls `saveVersion('TC-12', {spec:'srckube/v1', testCase:'TC-12', application, steps}, 3)`, shows the warnings from the response, and calls onSaved;
  - a 400 with `errors:[{path:'steps[1].fill.element', message}]` shows the message on step 2;
  - a 409 shows the server message and a Reload button, and keeps the steps;
  - an apiRequest step shows "API step" read-only and is in the payload unchanged;
  - lint warnings render live ("The test has no assertion");
  - the auto-wait copy is visible.
- [ ] Fail, implement, pass. Commit `feat(AD-02,AD-03,AD-11): full-screen step editor`.

### Task 6: RunPanel
**Files:** Create `frontend/src/Components/automation/RunPanel.tsx`, test `__tests__/RunPanel.test.tsx`.

**Produces:** `<RunPanel testCaseId version steps={Step[]} canRun canRunProtected onEnvironmentChange={(env: LintEnv|null)=>void} onFinished={(job)=>void} />`.

- [ ] Tests (fake timers):
  - a protected environment is disabled for `canRunProtected=false`, with "Protected: needs a manager";
  - Run queues `{testCaseId, version, environmentId}`;
  - polling shows step 1 passed and step 2 running, then failed with its error, and stops after a finished status (getJob call count stops growing);
  - Cancel calls cancelJob;
  - runners 503 → "Automated runs aren't available on this server yet" and no Run button;
  - no online runner → the no-runner message, Run still enabled;
  - `canRun=false` → no Run button;
  - a job in `error` shows job.error.message.
- [ ] Fail, implement, pass. Commit `feat(PB-01): run on an environment and watch each step`.

### Task 7: AutomationResults + AutomationTab + TestCaseDetail wiring
**Files:**
- Create `frontend/src/Components/automation/AutomationResults.tsx` and `AutomationTab.tsx`
- Tests: `__tests__/AutomationResults.test.tsx`, `__tests__/AutomationTab.test.tsx`, `__tests__/AutomationTab.a11y.test.tsx`
- Modify `frontend/src/workbench/detail/modules/TestCaseDetail.tsx` (add the tab to the saved case's tabs, passing `values.TestCaseId`)

**Produces:**
- `<AutomationResults testCaseId awaitJobId?={string|null} />`, which refetches every 2 s, for up to 30 s, until a row with automationJobId === awaitJobId appears;
- `<AutomationTab testCaseId />`.

- [ ] Tests:
  - results: list rows, expand to steps, empty "No automated results yet";
  - tab:
    - an empty list from listVersions (the route answers `[]`, not 404, for a case with no test) shows "No automated test yet", plus "Create automated test" for a contributor and nothing for a viewer;
    - with versions, it shows sentences of the latest;
    - choosing v1 shows its steps and "Restore into editor";
    - a viewer sees no Edit or Run;
    - Edit opens the dialog;
  - axe is clean;
  - TestCaseDetail shows an "Automation" tab for a saved case.
- [ ] Fail, implement, pass. The full frontend suite and `npx tsc --noEmit` are green. Commit `feat(AD-01): Automation tab on the test case`.

### Task 8: Verification, review, delivery
- [ ] Backend unit suites, the testPlanExecutionService jest, and live results.api through the swapped stack (coordinate with srckubetest-9d, swap, then restore).
- [ ] e2e: `npm run e2e -- --stored --runs 20 --cancel-one` and `npm run e2e:record`, with no runs left behind.
- [ ] A browser check of the real app with screenshots into the scratchpad.
- [ ] Whole-branch review (one Opus subagent, code-reviewer template). Fix Critical and Important findings RED→GREEN.
- [ ] Add the decision row to the requirements doc. Update memory. Push, then write the compare link and a PR body in the scratchpad.
