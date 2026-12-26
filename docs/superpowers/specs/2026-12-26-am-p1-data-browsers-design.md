# Automation Phase 1, slice 4: data and browsers (PB-06, PB-04)

**Status:** approach chosen by me under the 2026-12-26 programme brief. Stacked on `feat/am-p1-editor-depth`.
**Requirements:**
- PB-06: each dataset row runs as its own iteration and reports as its own result, consistent with the existing per-iteration results.
- PB-04: Playwright runs on Chromium, Firefox or WebKit, headed or headless; viewport and locale are configurable.
- From the brief: Run lets you pick the browser, the data and a named run.

## Why
Run always used Chromium, headless, with no data and its own run. A data-driven test (`${data.email}`) could not run
from the app at all: the orchestrator refused it with "No value for data.email".

**Success:**
1. On TC-12 (bound to a 3-row dataset) a tester opens Run and picks Firefox, headed, "All 3 rows", and "Run-41"
   (a manual run that holds TC-12).
2. Three jobs run, one per row.
3. Run-41 now shows TC-12's iterations 0, 1 and 2 with their own Pass/Fail, steps and data values, as a manual tester's
   iterations would.

## Design

### Orchestrator (not deployed)
- **`POST /api/v1/jobs`** for a stored test also takes:
  - `dataRows`: `"all"` or a list of row numbers (0-based);
  - `headed`: boolean;
  - `viewport`: `{ width, height }`, each 320–3840;
  - `locale`: a BCP-47 tag such as `en-GB`.
- With `dataRows`:
  - the orchestrator reads the case's bound dataset from testRepo with the caller's token (`clients.getTestCaseDataset`);
  - it queues **one job per row**, each with that row as `data`, plus `iterationIndex` (the row number), `iterationValues` (the row) and a shared `batchId` (`BAT-<n>`);
  - every row must supply the values the spec needs (400 naming the row and column otherwise);
  - at most 100 rows, the dataset cap.
  - The response stays `{ data: <first job> }` and adds `jobs: [...]` and `batchId`.
- Without `dataRows`, the job behaves as before: iteration 0, no batch.
- **`GET /api/v1/jobs?batchId=BAT-n`** lists a batch's jobs.
- The **claim** payload adds `headed`, `viewport` and `locale`, and the event adds `batchId`, `iterationIndex` and `iterationValues`.
- **Named runs:** the row checked at queue time is the case's row for each iteration. A named run that lacks an iteration row gets one added (below), so only the case itself must be in the run.

### Agent and engine
- The session uses the job's `headed` (it overrides the agent's own `--headed` default), `viewport` and `locale`.
- Firefox and WebKit already launch in the engine. A runner advertises `browser:firefox` / `browser:webkit` in its capabilities, and EX-07 routes jobs by them.

### testPlanExecutionService (deployed: goes live on merge)
- **Consumer:**
  - An event with a `batchId` writes into one own run per batch (`automationBatchId`, a new unique partial index per project), adding the iteration's row if absent. The first iteration's event creates the run, and concurrent iterations retry on the unique key.
  - A named run fills the case's row for that `iterationIndex`, or adds one if the run has none.
  - Rows carry `iterationValues`.
  - Single jobs behave exactly as before.
- **`GET /api/v1/testexecution/runs-for-case?testCaseId=TC-n`** (`read`, scoped) lists the runs that hold the case, newest first: `{ runId, runName, source, iterations }`. The Run picker uses it.

### Frontend (deployed)
- **Run panel:**
  - **Browser** (Chromium, Firefox, WebKit);
  - **Show the browser** (headed);
  - **Data**, when the case has a dataset: "All N rows" (the default), "Row k: …", or "No data";
  - **Record results in**: "A new run" (the default) or a run that holds this case;
  - **Viewport and locale** under "More options".
- With data, the panel shows one line per iteration (status, row values, expandable steps), polling the batch.
- **Past results** group iterations under their run and label them "Iteration 2 (email = bob@example.com)".
- **Lint** drops the "no data row" warning for `${data.x}` whose column exists in the bound dataset, because Run now carries rows.

## Rulings (mine, for the owner to check)
1. **One job per dataset row**, sharing a batch. Iterations can then run on different runners in parallel (EX-04),
   retry alone, and fail alone. Considered: one job looping over rows. Cost if wrong: N queue entries per run; the
   results list groups them.
2. **Data values travel with the result as `iterationValues`.** They are dataset content every project member can
   already read, and the run shows them as manual iterations do. Secrets never travel. Cost if wrong: a team keeping
   sensitive values in a dataset (instead of secrets) sees them on the run, exactly as manual runs show them today.
3. **A named run without a row for an iteration gets one added**, rather than refusing. Cost if wrong: a manual run
   grows automated iteration rows the planner did not create.
4. **Headed runs are a run setting**, honoured only by a runner with a display. A pool runner without one fails the
   job with the browser's error. Cost if wrong: a confusing failure on headless servers until capability tags
   (slice 8) can route `display` jobs.

## Changes after the browser check and the whole-branch review (2026-12-26)
- **Browser check:** "Record results in" showed a blank box (MUI shows nothing for an empty-string option); its
  default is now a real "A new run" value.
- **Review C1:** a batch could add iteration rows to a run nobody had opened; opening the case then made first-open
  enrichment push the same iterations again (duplicate rows). Enrichment now skips iterations that already have a row.
- **Review I2:** runs-for-case returned the 20 newest runs including automation's own, filtered after the limit, so
  manual runs vanished from the picker. Automation runs are now excluded in the query.
- **Review I3:** the consumer's new paths now have unit tests against a fake model: concurrent first iterations,
  redelivery, a version conflict, named runs, a single job, and a duplicate key on another index.
- **Review I4:** picking a browser no online runner has now warns that the run will wait for one with `browser:<name>`.
- **Review I5:** a batch is all or nothing: if queueing fails part way, the jobs already queued are cancelled.
- Minors fixed: the batch run's duplicate-key retry only applies to the batch index; the batch query is keyed by
  project; viewport and locale are disabled while a run is active.
