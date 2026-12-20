# AM-06 Permissions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** five GV-01 permissions in the shared role table, enforced on the automation routes.
**Architecture:** new actions in `backend/shared/service-core/permissions.js` (and its frontend mirror). Routes swap `write`/`delete` for them. Live suites prove the wiring with one persona per role.
**Tech Stack:** Node/Express, jest, supertest, axios; CRA jest for the frontend.
**Spec:** `docs/superpowers/specs/2026-12-20-am-06-permissions-design.md`

## Global Constraints
- Action names exactly: `author_automation`, `run_automation`, `run_protected_environments`, `manage_runners`, `manage_secrets`.
- Table exactly as in the spec. Existing cells unchanged. `ROLES` stays four.
- Legacy `/api/v1/automation` and `/api/v1/objectrepo` routers unchanged. Agent routes (runner token) unchanged.
- TDD. GR-2: no history rewrites. Run `git diff --cached --stat` before every commit.

## Review Focus
1. A contributor can still save a recorded test and its elements (the recorder path): `author_automation` true for contributors. Covered in the live automationService and objectRepo suites.
2. An archived project refuses the new actions. Covered by an authorize unit test.
3. Frontend and backend tables drift. Each suite asserts its expected table covers exactly its `ACTIONS`, and both suites hold the same expected table.
4. An API key: `authorize()` short-circuits for `req.apiKeyAuth`. No automation route accepts API keys (they mount `protect()` only), so nothing changes. Noted, not tested.
5. A user who isn't a member gets 403 before authorize. This was already covered by the tenantIsolation suites.

---

### Task 1: The shared table
**Files:** `backend/shared/service-core/permissions.js`, `__tests__/permissions.test.js`, `__tests__/authorize.test.js`, `README.md`.
**Produces:** `ACTIONS` with the 5 names appended; `PERMISSION_MATRIX` rows per the spec.
- [ ] Extend `EXPECTED` in permissions.test.js with the 5 columns, plus a test `the expected table names exactly ACTIONS` (`Object.keys(EXPECTED.admin)` sorted equals `ACTIONS` sorted). Add an authorize test: archived project with role admin refuses `run_automation` with 403.
- [ ] Run `npx jest __tests__/permissions.test.js __tests__/authorize.test.js` in service-core. Expected: FAIL on the new cells.
- [ ] Add the actions and cells. Document them in the comment above `ACTIONS` and in the README.
- [ ] Run the whole service-core suite. Expected: all pass. Commit `feat(AM-06): the five automation permissions in the shared role table`.

### Task 2: Frontend mirror
**Files:** `frontend/src/permissions.ts`, `frontend/src/permissions.test.ts`.
- [ ] Mirror Task 1's test changes. Run `CI=true npx react-scripts test --watchAll=false src/permissions.test.ts`. Expected: FAIL.
- [ ] Mirror the table. Run again: PASS. Then `npx tsc --noEmit -p .`: clean. Commit `feat(AM-06): mirror the automation permissions in the frontend`.

### Task 3: Routes
**Files:** orchestratorService `routes/{runners,jobs}.js` and `__tests__/unit/{runners,jobs}.test.js`; automationService `routes/tests.js` and `__tests__/unit/tests.test.js`; objectRepo `routes/elements.js` and `__tests__/unit/elements.test.js`; the three readmes.
- [ ] In each unit test, the authorize stub uses `roleCan(role, action)` from `@srckube/service-core`. The route-order tables expect the new actions. Add one test per service: a contributor is refused `POST /api/v1/runners` (403) and allowed `POST /api/v1/jobs`; a viewer is refused saving a version and creating an element.
- [ ] Run each service's unit suite. Expected: FAIL on the new actions.
- [ ] Swap the actions per the spec's route table. Remove the `TODO(AM-06)` comments and update the readmes.
- [ ] Run the three unit suites. Expected: all pass. Commit `feat(AM-06): the automation routes check the new permissions`.

### Task 4: Live proof
**Files:** `backend/shared/test-utils/rbacProject.js` (new); `orchestratorService/__tests__/rbacMatrix.test.js`, `automationService/__tests__/rbacMatrix.test.js`, `objectRepo/__tests__/rbacMatrix.test.js` (new).
**Produces:** `createRbacProject(label) → { projectId, clients: {admin, manager, contributor, viewer}, adminClient, cleanup() }`, modelled on releaseService's rbacMatrix setup, with `withCacheRetry` exported.
- [ ] Orchestrator: register a runner is 201 for admin and manager, 403 for contributor and viewer; delete runner the same; queue a job (inline spec) is 201 for admin, manager and contributor, 403 for viewer; cancel the same. automationService: saving a version is 201 for contributor and 403 for viewer. objectRepo: create is 201 for contributor and 403 for viewer; update the same; delete is 403 for contributor and 200 for manager.
- [ ] Swap the branch images in (announce first), then run the three live suites plus the existing ones. Expected: all pass. Restore and diff the 68 probe paths. Commit `test(AM-06): each role gets exactly its automation permissions, live`.

### Task 5: Record
- [ ] Add a decision row to the requirements doc (GV-01, dated 2026-12-20). Write the PR body with the realm-check commands for the owner. Push. Update memory.
