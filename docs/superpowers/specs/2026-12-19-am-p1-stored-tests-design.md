# Automation Phase 1, slice 2: stored tests and the object repository

Date: 2026-12-19. Status: approved by the owner in conversation (approach A), 2026-12-19.
Requirements: "Test Automation Module — Requirements" (Claude Doc): AD-01, AD-11, AD-12 (save-time part), OR-01, OR-02, OR-03; RS-01 (job side only).
Builds on slice 1, the local agent (`feat/am-p1-agent`).

## Intent

A test is saved in srckube against its test case, and queued by that test case's id, instead of being
pasted whole into every job. Its elements live once, in a shared object repository, so changing an
element changes every test that uses it. The recorder and the visual editor both need somewhere to
save, so this comes before either.

**Success:** a tester creates the four login elements and saves the login test against an existing test
case; a job queued with `{ testCaseId }` runs it on the local agent; the job records the automation
version it ran. Twenty such jobs in a row pass through the real stack.

## Goals

1. **Automated test versions** (AD-01, AD-11) in automationService. A test belongs to one repository
   test case, which must exist in the project. Every save makes a new, immutable version, numbered
   1, 2, 3…, and records the test case's version at that moment.
2. **Elements** (OR-01, OR-02) in objectRepo, grouped by application and page, each with one to ten
   locators in order of preference.
3. **Where used** (OR-03): for an element, the test cases whose latest version uses it.
4. **Save-time warnings** (AD-12, the part that needs no editor): the save answers with warnings for
   elements the object repository does not have yet. A save is never refused for this: the recorder
   will save steps before their elements exist.
5. **Queue a stored test**: `POST /api/v1/jobs` also accepts `{ testCaseId, version? }`. The
   orchestrator takes the spec from automationService and the current locators from objectRepo, and
   the job records `testCaseId` and `automationVersion`.

## Non-goals (later slices)

- The recorder, the visual editor, the code view.
- Binding results to a test run (EX-01, RS-01's run side). The job carries the ids that binding needs.
- Environments and stored secrets (EX-03): env and data values still come inline on the job.
- Renaming or moving an element. A rename would have to rewrite every test that names it.
- Datasets driving iterations (PB-06).
- Migrating or removing the Gherkin store and the legacy objectRepo records. Both stay as they are.

## Anti-goals

- Breaking a route the frontend calls today (`/api/v1/automation`, `getStepDef`, `/api/v1/objectrepo`).
- A save that silently loses the last person's save.
- Data from one project visible in, or usable from, another.

## Approaches

| | Where the data lives | Trade-off |
|---|---|---|
| **A (chosen)** | Tests in automationService, elements in objectRepo; the orchestrator assembles both at queue time. | Matches the requirements doc's service plan. Two extra calls when a test is queued, each made with the caller's own token. |
| B | Tests and elements in automationService. | Where-used is one local query; but it departs from the doc and leaves objectRepo dead. |
| C | Elements embedded in each test version. | Rejected: OR-03 cannot work. |

The owner chose A on 2026-12-19.

## Design

### Calls between services

Every call between services forwards the caller's own `Authorization` and `X-Project-Id`, as
testPlanExecutionService and reportingService already do, through `requestWithRetry` from
service-core, to the service's internal address. Project scope and permissions therefore apply in the
called service exactly as they would to the caller. Addresses come from env vars in the existing
convention: `testRepoService`, `objectRepoService`, `automationService` (`host:port`).

| Caller | Calls | For |
|---|---|---|
| automationService | testRepoService `GET /api/v1/testrepo?TestCaseId=TC-n` | the test case exists; its `version` |
| automationService | objectRepo `POST /api/v1/objectrepo/elements/resolve` | save-time warnings |
| orchestratorService | automationService `GET /api/v1/automation/tests/TC-n[/versions/v]` | the spec |
| orchestratorService | objectRepo `POST /api/v1/objectrepo/elements/resolve` | the locators |

### objectRepo: elements

New collection `elements` in `srckube-objectrepo`. The legacy `objectrepos` collection and its routes
are untouched.

| Field | |
|---|---|
| `id`, `elementId` | `getNextSequence(db, 'element')`; `EL-n`. |
| `projectId` | from the verified scope. |
| `application` | text, 1–100 characters; the spec's `application`. |
| `page`, `name` | each `^[A-Za-z][A-Za-z0-9_]*$`. A step names the element `page.name`. |
| `locators` | 1–10 of `{ strategy, value, name? }`, in order of preference; strategy one of role, testId, label, text, css, xpath. |
| `createdBy`, `updatedBy`, timestamps | |

Unique index `{ projectId, application, page, name }`; index `{ projectId, elementId }` unique.

Routes, mounted at `/api/v1/objectrepo/elements` ahead of the legacy router, each
`keycloak.protect() → requireProjectScope() → authorize()`:

| Route | Action | Does |
|---|---|---|
| `GET /` | read | List; `?application=`, `?page=`. Sorted by application, page, name. |
| `POST /` | write | Create; 409 "Element Login.Email already exists in web-shop". Audited. |
| `GET /:elementId` | read | One element; 404 outside the project. |
| `PUT /:elementId` | write | Replaces `locators` only. Audited with before and after. |
| `DELETE /:elementId` | delete | Deletes. Audited. Tests that still name it get the save-time warning and a 400 at queue time. |
| `POST /resolve` | read | `{ application, names: ["Login.Email", …] }` → `{ elements: [{ name, locators }], missing: [names] }`. At most 500 names. |

`names` are values, not keys, so the security stack leaves their dots alone.

### automationService: test versions

New collection `testversions` in `srckube-automation`. The Gherkin `automations` collection and its
routes are untouched.

| Field | |
|---|---|
| `projectId` | from the verified scope. |
| `testCaseId` | `TC-n`; equals `spec.testCase`. |
| `version` | 1, 2, 3… per test case. |
| `testCaseVersion` | the test case's `version` in testRepoService when saved (AD-11). |
| `application` | copied from the spec, for where-used. |
| `spec` | the validated srckube/v1 spec (Mixed). |
| `elementRefs` | the element names the spec uses (from `findReferences`). |
| `createdBy`, `createdAt` | |

Unique index `{ projectId, testCaseId, version }`: two saves can never both become version n.
Index `{ projectId, application, elementRefs }` for where-used.

**Saving** takes `{ spec, baseVersion }`. `baseVersion` is the version the editor started from: 0 for
a first save. If it is not the current latest, the save is 409 "TC-12 was changed by someone else
(now version 4); reload it". The insert itself is the final guard: a duplicate-key error on the unique
index is the same 409. So a save never silently replaces someone else's.

Routes, mounted at `/api/v1/automation/tests` ahead of the legacy router:

| Route | Action | Does |
|---|---|---|
| `GET /` | read | The latest version of every test in the project: `testCaseId`, `version`, `application`, `createdAt`, `createdBy`. |
| `GET /usage?application=&element=` | read | Test cases whose **latest** version uses the element: `[{ testCaseId, version }]`. |
| `GET /:testCaseId` | read | The latest version, with its spec; 404 "TC-12 has no automated test". |
| `GET /:testCaseId/versions` | read | All versions, newest first, without specs. |
| `GET /:testCaseId/versions/:version` | read | One version with its spec. |
| `POST /:testCaseId/versions` | write | Save. 400 with field errors for an invalid spec; 400 when `spec.testCase` differs from the path; 404 when the test case is not in the project; 409 as above. 201 `{ data, warnings }`. Audited. |

Warnings: `Element Login.Email is not in the object repository for web-shop yet`. If objectRepo
cannot be reached, the save still succeeds, with the warning "Elements could not be checked".
If testRepoService cannot be reached, the save fails with 502: AD-01 is a must.

### orchestratorService: queueing a stored test

`POST /api/v1/jobs` takes either `{ spec, elements, … }` (today's form, unchanged) or
`{ testCaseId, version?, env, data, browser }`. Both together is 400. For the stored form:

1. Read the version (latest unless `version` is given). 404 from automationService → 404 "TC-12 has no
   automated test" (or "…no version 3").
2. Resolve `specRequirements(spec).elements` in `spec.application`. Any missing → 400
   "Element Login.Email is not in the object repository for web-shop".
3. Continue exactly as the inline form: `checkRunnable`, then create. The job adds `testCaseId` and
   `automationVersion` (additive fields, empty on inline jobs).

Network failures and 5xx from either service → 502 "Could not reach automationService" (or objectRepo).
A 401 or 403 from them is passed on as-is.

The job is a snapshot: editing an element after queueing does not change a queued job.

### Deployment and configuration

- Kong: no change. `/api/v1/automation` and `/api/v1/objectrepo` already route to these services.
- `backend/docker-compose.yml` and the generated production compose: automationservice gets
  `testRepoService`, `objectRepoService` and `AUDIT_MONGO_URI`; objectrepo gets `AUDIT_MONGO_URI`;
  orchestratorservice gets `automationService` and `objectRepoService`.
- automationService and objectRepo **are deployed in production**. These routes go live when this
  merges, behind the usual login, project scope and permission checks. The orchestrator stays
  undeployed.
- automationService's Dockerfile copies `shared/automation-spec`, as the orchestrator's does.

### Testing

- Unit tests per service with the in-memory model store, moved from orchestratorService to
  `backend/shared/test-utils/memoryStore.js` so all three services share one copy. The calls between
  services are injected functions, so unit tests use fakes. Added to CI.
- Live suites through Kong on real Mongo for both new route sets, including tenant isolation (a
  project-B user can neither read nor save project-A tests or elements) and the save race.
- The agent's end-to-end script gains `--stored`: create a test case, the four elements and the test,
  then queue 20 jobs by `testCaseId`; it removes what it created afterwards.

## Left to the builder

- Exact copy of messages not quoted here, following the quoted ones.
- Whether `GET /` for tests pages; 200 latest-per-test is enough for the pilot.
