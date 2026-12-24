# RS-01 / RS-02: automated results land on test cases

**Status:** the owner chose the approach on 2026-12-24: "Own run, or a named run", delivered by "Event + outbox". Stacked on `feat/am-16-environment-secrets`.
**Requirements** (https://claude.ai/artifact/RwWe7YW6eH8y9TrqdtrfGp):
- RS-01: results bind to test case, automation version, iteration, run, environment, runner and commit.
- RS-02: each step shows status, duration and evidence; the failing step opens first.
- EX-06: a cancelled run keeps its partial results.

## Why
Today a finished job's result exists only in the orchestrator's job record. No results screen, report or traceability view in srckube sees it. Those all read testPlanExecutionService's runs (TestExecution, "Run-N"), so automated results must land there. The rest of Phase 1 builds on this: CI output (CI-05), suites (EX-01) and the editor's run panel.

## Goals
1. A job queued from a stored test records its result in testPlanExecutionService once it finishes:
   - **in its own new run** (`source: 'automation'`) with one row for its test case; or
   - **in a run the job names** (`testExecutionId`), filling that test case's row there.
2. The row carries:
   - the status;
   - the duration, start and finish times;
   - the error message;
   - each step's index, keyword, summary, status, duration and error;
   - the job, automation version, runner, browser and environment.
3. Delivery is reliable. A result is never lost because Redis was down or a service restarted, and it is never written twice.
4. Existing reports count automated results with no change, because they already read every run whatever its source.

## Non-goals
- Any UI (AM-23 and the editor's run panel). The data is readable through the existing run routes.
- Storing evidence bytes. There is no evidence store yet. The agent reports screenshot metadata only, and the row keeps those names.
- Commit, branch and build URL (CI-07). They arrive with the CLI. The row has no field for them yet.
- Dataset iterations (PB-06). A job runs one data row and fills iteration 0.
- Results for inline-spec jobs. Editor dry runs have no test case.
- Notifications and audit of results.

## Anti-goals
- A result written twice, or an older result overwriting a newer one in a named run.
- A secret value in the event, the run or a log. The event carries the masked step summaries the agent already reported, and never env or data values.
- A human's run silently gaining rows. A named run is only filled when it already has that test case's row.
- A request path that fails because Redis is down. Completion still answers at once.

## Approaches (the owner chose 1 + A)
**Where the result lands:**
1. **Own run, or a named run (chosen).** No clutter from dry runs, and suites can later share one run.
2. A new run per job. Simplest, but it clutters the runs list, and a manual plan run can't take an automated result.
3. Only into a named run. Tidy, but a lone "run this test" leaves no trace.

**How it travels:**
- **A. Event + outbox (chosen).** It uses the Redis Streams backbone (ADR-004) and needs no new service-to-service auth. The orchestrator keeps a "not published" mark and retries until Redis accepts the event.
- B. Direct call with the client-credentials service account. Immediate, but it adds an internal route that trusts a projectId sent by another service.

## Design

### Stream
`automation-result`, added to service-core's `EVENT_STREAMS` as `AUTOMATION_RESULT`. Consumer group `testplanexecutionservice`.

### Orchestrator

**Queueing** (`POST /api/v1/jobs`), additive:
- `testExecutionId` (optional): the run's 24-hex `_id`, as testPlanExecutionService addresses runs. It is only allowed with `testCaseId`; otherwise 400 "testExecutionId needs a stored test (testCaseId)". The orchestrator reads the run with the caller's token: 404 "Run not found" when it doesn't exist in the project. If the run has no row for that test case at iteration 0, it answers 400 "<Run-N> has no row for <TC>". The job stores `testExecutionId` and `runName`.
- For a stored test it also reads the test case's summary from testRepoService with the caller's token and stores `testCaseSummary`. A failure there is not fatal, and the summary is left out.
- With an environment, the job also stores releaseService's numeric `environmentNumericId`, because TestExecution.environmentId is that number.

**The outbox:**
- Job fields: `resultState` ('pending' | 'published'), `resultPublishedAt` and `resultAttempts`.
- A stored-test job becomes `pending` when it finishes:
  - by the agent's completion, which includes a cancel that was running;
  - by stale expiry.
- A queued job that is cancelled never ran, so it records nothing.
- `publishPending()` publishes up to 50 pending jobs, oldest finish first. It marks a job `published` once Redis accepts the event (XADD returns an id). On the first failure it adds one to `resultAttempts` and stops until the next pass.
- It runs right after a completion, without holding up the reply, and every 15 seconds from a sweeper. The sweeper also expires stale jobs across all projects, so a vanished runner's job finishes without anyone reading it.
- The update to `published` filters on `resultState: 'pending'`, so two passes can both publish. The consumer is idempotent, so that is harmless.

**The event** (built from the job, never from a request):
`{ jobId, projectId, testCaseId, testCaseSummary?, automationVersion, testExecutionId?, status, startedAt, finishedAt, durationMs, error?, steps: [{ index, keyword, summary, status, durationMs, error? }], evidence: [{ kind, name }], runnerId, browser, environmentId?, environmentNumericId?, environmentName?, createdBy }`

### testPlanExecutionService

**Model, additive (GR-7):**
- TestExecution gains:
  - `source` enum + 'automation';
  - `automationJobId` (String) with a sparse unique index, so a job creates at most one run.
- Each row (ExecutionTestCaseSchema) gains:
  - `automationJobId`, `automationVersion`, `runnerId`, `browser`, `environmentName`, `finishedAt`;
  - `automationSteps: [{ index, keyword, summary, status, durationMs, errorMessage }]` (default undefined);
  - `evidence: [{ kind, name }]` (default undefined).
- Existing fields are reused: `TestStatus`, `durationMs`, `startedAt`, `errorMessage`.

**Status mapping:**

| Job | Row's TestStatus |
|---|---|
| passed | Pass |
| failed | Fail |
| error | Blocked (the test could not reach a verdict) |
| cancelled | nothing is recorded (see the review changes below) |

**The consumer** (`consumers/automationResult.js`):
1. It checks the event's shape. A malformed event throws, and subscribe() sends it to the dead-letter stream.
2. **Named run:** load `{ _id: testExecutionId, projectId }`, then find the row for `TestCaseId` at iteration 0 (an absent iterationIndex counts as 0).
   - If the run or the row is missing, it throws and the event goes to the DLQ.
   - If the row already holds this job (`automationJobId`), it does nothing.
   - If the row holds a result that finished later, it does nothing.
   - Otherwise it writes the automation fields and saves. The row's manual `TestSteps` are untouched.
   - On a Mongoose VersionError it retries up to 3 times.
3. **Own run:** if a run with this `automationJobId` exists, it does nothing. Otherwise it creates one:
   - `{ projectId, source: 'automation', automationJobId, environmentId: environmentNumericId, TestCases: [row] }`;
   - the row includes `TestCaseSummary` and `TestSteps: []`. As with CI ingest, the empty list stops first-open enrichment from pushing manual steps or iteration rows into an automated run;
   - a duplicate-key error (11000) means another delivery won, and is treated as done.
4. Mapping the event to row fields is a pure function, `toAutomationRow(event)`.

## Threat notes
- The consumer trusts the event's `projectId`. Redis is internal to the stack, as it is for every other stream, and the orchestrator builds the event from a job it scoped when the job was queued.
- A named run is checked with the queuer's own token, so nobody can write into a run they can't read. Writing rows needs `run_automation`, which is contributor and up, the same people who can write runs by hand.

## Testing
- **Unit, orchestrator:**
  - queueing with `testExecutionId`: the run is checked, a missing row gives 400, and without testCaseId it gives 400;
  - the summary is stored, and a failed lookup isn't fatal;
  - completion makes a stored-test job pending and an inline job not;
  - a queued-then-cancelled job records nothing, and a stale expiry makes a job pending;
  - `publishPending`: publishes and marks; a null publish counts an attempt and leaves the job pending; oldest first; limit 50;
  - the event has no env or data values.
- **Unit, testPlanExecutionService:** `toAutomationRow`, which covers the status map, the steps and the evidence.
- **Unit, service-core:** `AUTOMATION_RESULT` in `EVENT_STREAMS`. `memoryStore` gains `$exists`, with a test.
- **Live, through Kong and the real Redis:** a stored test is queued and a runner claims it, reports steps and completes it. Then:
  - a new automation run appears with the row's status, steps and binding fields;
  - completing the same job's event again (republished by the sweep) does not create a second run;
  - a run named at queue time gets its row filled, and its other rows are untouched;
  - a failed job gives Fail, and a running job cancelled gives No Run with its partial steps.
- **e2e:** `npm run e2e -- --stored` still passes.

## Left to the builder
File split, test names, the sweeper's start and stop wiring, and the wording of messages beyond those fixed above.

## Changes after the whole-branch review (2026-12-24)
- **Delivery survives consumer restarts and Mongo blips** (goal 3). The consumer's group starts at the beginning of the stream (`startId: '0'`), so an event published before the group first existed still counts. Messages a crashed or restarted consumer read but never acked are reclaimed after 30 s (XAUTOCLAIM). Only a permanent failure (a malformed event, or a named run or row that has gone) goes to the dead-letter stream. Any other failure stays pending and is retried. These are opt-in `subscribe()` options in service-core, so every other consumer is unchanged.
- **The run index is per project**: `{ projectId, automationJobId }`, unique and partial, applying only to runs that have the field. A duplicate-key error counts as done only if the run is really there in that project; otherwise it is dead-lettered. The client create and update routes strip `source` (except 'ui') and every automation field, so no client can plant a job id to block a result.
- **Filling a named row again sets every automation field.** Fields the new result lacks are cleared, so a passing result never keeps an earlier error.
- **A cancelled job records nothing.** It used to be "cancelled → No Run". Coverage takes the latest run's status, so pressing Cancel would have replaced the case's last real verdict. The partial steps stay on the job (EX-06). A job that went stale is still Blocked.
