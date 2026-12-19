# Stored Tests and Object Repository Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Save automated tests per test case (versioned) in automationService, elements in objectRepo, and queue a stored test by `testCaseId`.

**Architecture:** Two new collections behind new routers mounted ahead of each service's legacy router; the orchestrator assembles spec and locators at queue time with the caller's forwarded token. Routers are factories with injected models, auth middleware, audit and service clients, as in orchestratorService.

**Tech Stack:** Node/Express, mongoose 5, `@srckube/service-core`, `@srckube/automation-spec`, jest + supertest.

**Spec:** `docs/superpowers/specs/2026-12-19-am-p1-stored-tests-design.md`

## Global Constraints

- GR-7: additive schema changes only. Legacy routes (`/api/v1/automation`, `/getstepdef`, `/api/v1/objectrepo`) answer exactly as before.
- Every query scoped to `req.projectScope.projectId`; projectId never from the body.
- Every route: `protect() → scope() → authorize(action)`.
- Named lists, never maps keyed by user names (the security stack deletes dotted keys).
- Strategies: role, testId, label, text, css, xpath. Locators 1–10. Page/name `^[A-Za-z][A-Za-z0-9_]*$`.
- Calls between services forward `Authorization` and `X-Project-Id` via `requestWithRetry`; addresses from env `testRepoService`, `objectRepoService`, `automationService`.
- No Kong change.

## Review Focus

1. Two saves racing from the same base version: exactly one 201, the other 409 (unique index is the final guard).
2. Where-used must answer for the **latest** version only: an element dropped in v2 no longer lists the test.
3. A `testCaseId` from another project: 404 on save (testRepo scoped) and on queue (automationService scoped).
4. Legacy route shadowing: `GET /api/v1/automation/:id` and `/api/v1/objectrepo/:id` still reach the legacy controller for real ids; `tests`/`elements` never reach it.
5. Downstream failure mapping: network/5xx → 502 with the named service; 401/403 passed through; never a 500 with a stack.

---

### Task 1: Shared memory store

**Files:** Move `backend/orchestratorService/testHelpers/memoryStore.js` → `backend/shared/test-utils/memoryStore.js`; orchestrator test requires updated.

- [ ] Move the file with `git mv`; update every `require('../../testHelpers/memoryStore')` in orchestrator tests.
- [ ] Add to the store: `create` throws a duplicate-key error (`code: 11000`) when a model's unique index fields collide (the store is told the unique keys: `memoryStore(Model, { unique: [['projectId','testCaseId','version']] })`); `deleteOne`; `countDocuments`; `$regex` not needed.
- [ ] Test (in `backend/shared/test-utils/__tests__/memoryStore.test.js` run via orchestrator jest? No — orchestrator's jest roots only its folder): add the unique-key test to orchestrator `__tests__/unit/memoryStore.test.js`: second `create` with same keys rejects with `code 11000`; different version succeeds.
- [ ] Run: `npm run test:unit` in orchestratorService. Expected: all green (82 + new).
- [ ] Commit.

### Task 2: objectRepo elements

**Files:**
- Create: `backend/objectRepo/models/element.js`, `controllers/elements.js`, `routes/elements.js`, `__tests__/unit/elements.test.js`, `__tests__/elements.api.test.js`
- Modify: `server.js` (mount `/api/v1/objectrepo/elements` before legacy), `package.json` (`test:unit`, supertest devDependency, jest `testPathIgnorePatterns` unchanged)

**Interfaces:**
- Produces: `createElementsRouter({ protect, scope, authorizeFn, Element, nextSequence, auditFn })`.
- `POST /resolve` `{ application, names }` → `200 { success, data: { elements: [{ name, locators }], missing: [name] } }`.

- [ ] Unit tests first (supertest, memory store, stub auth as orchestrator `jobs.test.js`):
  - route order for all six routes; viewer cannot POST/PUT/DELETE.
  - create stores only application/page/name/locators; `elementId` `EL-1`; projectId from scope; audited.
  - create 400 for: bad page/name pattern, 0 or 11 locators, bad strategy, empty value, application empty or > 100.
  - create duplicate → 409 `Element Login.Email already exists in web-shop`.
  - list filters `application`, `page`; sorted application, page, name; other project's elements absent.
  - get/put/delete 404 for other project's element and for malformed id; put changes only locators (body `page` ignored), audited with before/after.
  - resolve: returns found with locators in stored order, missing names listed; names from other application or project are missing; > 500 names → 400; names not a list of strings → 400.
- [ ] Run, expect FAIL (module missing). Implement. Run, expect PASS.
- [ ] Live suite `__tests__/elements.api.test.js` through Kong (pattern: orchestrator `jobs.api.test.js`, service token, project 1; tenant isolation with a project-B persona as orchestrator's `tenantIsolation.test.js` 1b): create, duplicate 409, list, resolve, put, delete, project B cannot read/resolve/put/delete A's element; legacy `GET /api/v1/objectrepo` still 200.
- [ ] Commit.

### Task 3: automationService test versions

**Files:**
- Create: `models/testVersion.js`, `lib/clients.js`, `controllers/tests.js`, `routes/tests.js`, `__tests__/unit/tests.test.js`, `__tests__/tests.api.test.js`
- Modify: `server.js` (mount `/api/v1/automation/tests` before legacy), `package.json` (`@srckube/automation-spec`, supertest, `test:unit`), `dockerfile` (copy and install shared/automation-spec)

**Interfaces:**
- `lib/clients.js`: `createClients({ request = requestWithRetry, env = process.env })` → `{ getTestCase(req, testCaseId) → { version } | null, resolveElements(req, application, names) → { elements, missing } }`. Throws `DownstreamError(service, status)` for network/5xx; 401/403 → `DownstreamError` with that status.
- `createTestsRouter({ protect, scope, authorizeFn, TestVersion, clients, auditFn, now })`.

- [ ] Unit tests first:
  - route order; viewer cannot save.
  - save v1 with `baseVersion: 0`: 201, `version 1`, `testCaseVersion` from fake testRepo, `elementRefs` from spec, `application`; audited.
  - save with stale `baseVersion` → 409 `TC-1 was changed by someone else (now version 2); reload it`; missing/non-integer baseVersion → 400.
  - two concurrent saves from base 1 → one 201, one 409.
  - invalid spec → 400 `{ errors: [...] }`; `spec.testCase` ≠ path → 400; malformed path id → 404.
  - test case unknown to testRepo → 404 `No test case TC-9 in this project`; testRepo down → 502 `Could not reach testRepoService`.
  - warnings for missing elements; objectRepo down → 201 with `Elements could not be checked`.
  - GET latest / versions (newest first, no spec) / version n / 404s; other project's versions invisible.
  - `GET /` latest per test case; `GET /usage` lists TC only while its latest version uses the element (save v2 without it → gone); application required.
- [ ] Unit test for `lib/clients.js` with a fake `request`: forwards Authorization, X-Project-Id, correlation id; URL `http://${testRepoService}/api/v1/testrepo?TestCaseId=TC-1`; empty data → null; 503 → DownstreamError('testRepoService', 502 mapping); 403 → status 403.
- [ ] Run FAIL; implement; run PASS.
- [ ] Live suite through Kong: create a test case in testRepo (delete after), save v1, stale save 409, v2, versions, usage, project-B isolation (cannot read or save onto A's TC: 404), legacy `GET /api/v1/automation` 200.
- [ ] Commit.

### Task 4: orchestrator queues a stored test

**Files:**
- Create: `backend/orchestratorService/lib/clients.js` (same shape: `getTestVersion(req, testCaseId, version?) → { version, spec } | null`, `resolveElements`), unit test.
- Modify: `models/job.js` (`testCaseId: String`, `automationVersion: Number`), `controllers/jobs.js`, `routes/jobs.js`, `server.js`, `__tests__/unit/jobs.test.js`, `__tests__/jobs.api.test.js`.

- [ ] Unit tests first: stored form creates a job with spec from fake automation, elements from fake resolve, `testCaseId`, `automationVersion`; `version` passes through; both forms → 400 `Send either spec or testCaseId, not both`; unknown test → 404 `TC-9 has no automated test`; unknown version → 404 `TC-9 has no version 3`; missing element → 400 `Element Login.Email is not in the object repository for login-fixture`; automation down → 502; 403 passed through; inline form unchanged (existing tests green).
- [ ] Run FAIL; implement; run PASS (whole unit suite).
- [ ] Commit.

### Task 5: configuration, CI, docs

- [ ] `backend/docker-compose.yml`: env per the design; regenerate `deploy/docker-compose.prod.yml` with `deploy/generate-prod-compose.py`; diff shows only those env lines.
- [ ] CI: objectRepo and automationService unit steps in the automation job.
- [ ] Readmes for objectRepo and automationService (routes tables); orchestrator readme gains the stored form.
- [ ] Commit.

### Task 6: proof through the real stack

- [ ] Announce to peers; rebuild automationservice, objectrepo, orchestratorservice containers from this branch; throwaway-free Kong (no Kong change, but orchestrator routes need this branch's kong.yml as in slice 1).
- [ ] Run live suites of all three services. Expected: all green.
- [ ] `automation/agent/e2e/queue-replay.ts --stored --runs 20`: creates TC, elements, test; queues by testCaseId; expect 20/20 passed, each job `automationVersion 1`; cleans up.
- [ ] Restore containers to main, restore Kong, notify peers.
- [ ] Commit the e2e change.
