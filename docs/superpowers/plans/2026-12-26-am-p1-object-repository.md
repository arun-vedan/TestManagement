# Plan: object repository screen (OR-01–OR-04)

Design: `docs/superpowers/specs/2026-12-26-am-p1-object-repository-design.md`. TDD: each task's test is watched failing first.

1. automationService `usage` returns `steps` (unit test in `__tests__/unit/tests.test.js` first).
2. automationService `usage/counts` route + controller (unit tests: latest-only, application filter, project scope, 400 without application, route order before `/:testCaseId`).
3. Live: extend `__tests__/tests.api.test.js` for steps and counts (after building the image).
4. Frontend `automation/elements.ts` + tests.
5. `api/automationApi.ts` element/usage methods + tests.
6. `LocatorListEditor` + tests.
7. `ElementFormDialog` + tests.
8. `ElementDetail` + tests.
9. `Pages/objectRepository.tsx`, route in `App.tsx`, nav entry + tests (+ axe).
10. StepEditorDialog "New element" + tests.
11. Verify: automationService unit + live; objectRepo live; frontend jest + tsc; e2e stored/record; browser check.
12. Opus whole-branch review; fix Critical/Important red → green.
13. Restore stack, push, PR body, ledger, memory, requirements doc.

## Builder check (done by me)
- Every brief item maps to a task: tree (9), ranked locators (6, 8), create/edit/delete (7, 8), used by N with steps (1, 2, 8, 9), picker creates (10).
- No schema change; both backend changes are additive response fields/routes on a deployed service (automationService), read-only.
- `usage/counts` must be mounted before `/:testCaseId` or "usage" is read as an id — covered by the route test.
- Query values with dots (`element=Login.Email`) are values, not keys, so the security stack leaves them.
