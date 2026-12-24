# RS-01 / RS-02 automated results Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A finished stored-test job writes its result into testPlanExecutionService: into its own automation run, or into a run it named.

**Architecture:** The orchestrator marks a finished stored-test job `resultState: 'pending'` (the outbox). It publishes an `automation-result` event on Redis Streams, right after completion and from a 15 s sweeper, and marks the job published once XADD succeeds. testPlanExecutionService consumes the stream in group `testplanexecutionservice` and writes idempotently by jobId.

**Tech Stack:** Node/Express, Mongoose 5, ioredis Streams through service-core `publishEvent`/`subscribe`, Jest and supertest, live suites through Kong.

**Spec:** `docs/superpowers/specs/2026-12-24-rs-01-automation-results-design.md`

## Global Constraints
- Additive schema only (GR-7). No history rewrites (GR-2). TDD.
- Stream `automation-result` (`EVENT_STREAMS.AUTOMATION_RESULT`), consumer group `testplanexecutionservice`.
- Status map: passed→Pass, failed→Fail, error→Blocked, cancelled→No Run.
- The event never carries env or data values.
- Outbox batch is 50, and the sweeper runs every 15 000 ms.

## Review Focus
1. Redis is down at completion: the job stays pending and is published later (unit: publishPending with a null publish).
2. A duplicate delivery: no second run, and no rewrite of a named row (live: republish).
3. An older result arriving after a newer one for the same named row: the newer one stays (unit on the decision helper `shouldApply`).
4. A queued job cancelled before it ran: nothing is recorded (unit).
5. An inline job: no event (unit).

---

### Task 1: service-core stream name and memoryStore `$exists`
**Files:** `backend/shared/service-core/eventStreams.js` and its test. `backend/shared/test-utils/memoryStore.js`, tested in `orchestratorService/__tests__/unit/memoryStore.test.js`.
- [ ] Test: `EVENT_STREAMS.AUTOMATION_RESULT === 'automation-result'`. Test: memoryStore `find({ a: { $exists: true } })` returns only docs where `a` is set, and `$exists: false` the rest. Both fail.
- [ ] Implement both. Run both test files. Commit.

### Task 2: testPlanExecutionService model, row mapping and consumer
**Files:**
- Modify `models/TestExecution.js`.
- Create `lib/automationResult.js` and `consumers/automationResult.js`.
- Modify `server.js` and `package.json` (devDeps jest are already present).
- Test: `__tests__/unit/automationResult.test.js`, with a jest config that makes `__tests__/unit` runnable without the live stack.

**Interfaces:**
- Produces `toAutomationRow(event) → row` and `shouldApply(row, event) → boolean`, where false means it's the same job or the row holds a later finish.
- Produces `validateEvent(event) → string|null` and `createAutomationResultHandler({ TestExecution }) → async (event)`.
- [ ] Tests:
  - the status map (all 4 values);
  - steps map to `{index, keyword, summary, status, durationMs, errorMessage}`;
  - evidence maps to `{kind, name}`;
  - the row has the binding fields, `TestSteps: []` and `TestCaseSummary`;
  - `shouldApply` covers the same job, an older event and a newer event;
  - `validateEvent` rejects a missing projectId, jobId, testCaseId or status.
  - Watch them fail.
- [ ] Implement. Add the schema fields from the spec, with a sparse unique index on `automationJobId`. Write the handler as the spec describes (VersionError retry ×3, 11000 counts as done). In server.js, `subscribe(EVENT_STREAMS.AUTOMATION_RESULT, 'testplanexecutionservice', handler)`.
- [ ] Unit run green. Commit.

### Task 3: orchestrator queueing fields
**Files:** `lib/clients.js`, `controllers/jobs.js`, `models/job.js`. Tests: `__tests__/unit/clients.test.js` and `jobs.test.js`.

**Interfaces:**
- `clients.getRun(req, id) → { id, name, rows: [{ testCaseId, iterationIndex }] } | null`, via `GET /api/v1/testexecution/:id` on env `testPlanExecutionService`.
- `clients.getTestCaseSummary(req, testCaseId) → string | null`, via `GET /api/v1/testrepo?TestCaseId=<id>` on env `testRepoService`.
- `getEnvironment` also returns `numericId`.
- [ ] Tests:
  - testExecutionId without testCaseId → 400;
  - a bad id or an unknown run → 404 "Run not found";
  - no row → 400 "<Run-N> has no row for <TC>";
  - a good run → the job has testExecutionId and runName;
  - the summary is stored, and a throwing summary lookup still queues;
  - environmentNumericId is stored.
  - Watch them fail.
- [ ] Implement. Run green. Commit.

### Task 4: the outbox and the sweeper
**Files:**
- Modify `models/job.js`, `controllers/agent.js` and `lib/stale.js`.
- Create `lib/results.js`.
- Modify `server.js`, `backend/docker-compose.yml` (orchestrator: REDIS_URI, testPlanExecutionService, testRepoService, depends_on redis) and the readmes.
- Tests: `__tests__/unit/results.test.js`, `agent.test.js` and `jobs.test.js` (stale).

**Interfaces:**
- `resultEvent(job) → payload`.
- `createResultPublisher({ Job, publish, now }) → { publishPending(limit=50), nudge() }`.
- `expireStale` also sets `resultState: 'pending'` on stored-test jobs.
- [ ] Tests:
  - a stored-test completion → pending, and an inline one → no resultState;
  - stale expiry of a stored-test job → pending;
  - publishPending publishes the oldest first and marks it published with publishedAt;
  - a null publish → attempts+1, still pending, and the loop stops;
  - the event carries no env or data, and carries the steps and the binding;
  - the limit is respected.
  - Watch them fail.
- [ ] Implement. The sweeper is a `setInterval` (unref'd) calling `expireStale(Job, {}, now)` and then `publishPending()`. complete calls `nudge()` without awaiting it.
- [ ] Unit run green. Commit.

### Task 5: live proof, readmes and e2e
**Files:** `orchestratorService/__tests__/results.api.test.js`, the readmes for orchestratorService and testPlanExecutionService, and the PR body.
- [ ] Swap the containers, announced to peer sessions: orchestrator, testplanexecutionservice, automationservice and objectrepo. Then run the live suite. It covers:
  - an own run;
  - no duplicate after a republish (reset `resultState` to pending with mongosh, wait for the sweep, count runs);
  - a named run, filled with other rows untouched;
  - fail → Fail, and cancel → No Run with partial steps.
- [ ] Run all the orchestrator, automationService, objectRepo and testPlanExecutionService live suites, plus `e2e --stored`. Restore and probe. Commit.
