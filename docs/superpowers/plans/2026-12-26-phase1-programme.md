# Phase 1 programme ledger (automation module)

Started 2026-12-26. The brief: finish Phase 1 slice by slice (12 slices) until only Gate 1 is left.
After a context reset, read this file and memory (`automation-module-planned.md`) first, then carry on from **Next step**.

- Requirements doc: https://claude.ai/artifact/RwWe7YW6eH8y9TrqdtrfGp (Open questions table holds the rulings).
- Worktree: `/Users/arunganesha/srckubetest/.claude/worktrees/am-phase0`. Never work in the main checkout.
- Compare links: `https://github.com/<owner>/<repo>/compare/<base>...<branch>` (repo from `git remote get-url origin`).
- Standing rules: never merge or push main (deploy.yml = production); GR-2 no history rewrites; GR-7 additive schema;
  `git diff --cached --stat` before each commit; message srckubetest-9d before swapping shared containers and after restoring.
- Each slice: design in `docs/superpowers/specs/`, plan in `docs/superpowers/plans/`, TDD, unit + live suites
  (orchestrator `--runInBand`), `npm run e2e -- --stored --runs 20 --cancel-one`, `npm run e2e:record`,
  browser check on :3000 with screenshots, one Opus whole-branch review, restore stack, push, PR body in scratchpad.

## Stack (before this programme)
am-phase0 → phase0-followup → p1-agent → p1-stored-tests → p1-spec-fixes → p1-recorder → am-06-permissions →
am-16-environment-secrets → am-rs01-automation-results → am-p1-authoring-ui

## Carried-in deferred minors (from am-p1-authoring-ui and am-rs01)
- Results query scans a project's runs (only projectId indexed).
- No Retry after a polling error in the run panel.
- releaseService environment list failure → "No environment".
- Lint environment picked before run settings load keeps empty names.
- Step rows keyed by index.
- act() warnings in component tests.
- Orchestrator live suites fail in parallel (run --runInBand).
- ~~`frontend/e2e/auth/persona.ts` "already a member" failure~~ (fixed in slice 1).
- rs01: duplicate XADDs in bursts; sweeper stale query unindexed; no outbox backlog metric; late result can overwrite a
  manual verdict; Run-N number skip on duplicate-create race; own runs sort by delivery time; no mocked consumer retry tests.

## Slices

| # | Slice | Branch | Status | PR body |
|---|---|---|---|---|
| 1 | Object repository UI (OR-01–04) | feat/am-p1-object-repository | pushed, done | scratchpad/pr-am-p1-object-repository.md |
| 2 | Record from a test case (RC-01, RC-04, RC-05) | feat/am-p1-record-from-case | pushed, done | scratchpad/pr-am-p1-record-from-case.md |
| 3 | Editor depth (AD-04–07) | feat/am-p1-editor-depth | pushed, done | scratchpad/pr-am-p1-editor-depth.md |
| 4 | Data and browsers (PB-06, PB-04) | feat/am-p1-data-browsers | pushed, done | scratchpad/pr-am-p1-data-browsers.md |
| 5 | Evidence (PB-03, RS-02, GV-02, RS-03) | — | not started | — |
| 6 | Debug playback (PB-01, PB-02) | — | not started | — |
| 7 | API testing (AP-01–05, RC-07) | — | not started | — |
| 8 | Suites and execution (EX-01/02/04/05/06/07) | — | not started | — |
| 9 | CI (CI-01–07, CI-09) | — | not started | — |
| 10 | Selenium engine (WE-01–05) | — | not started | — |
| 11 | Governance closeout (GV-03, GV-04, minors) | — | not started | — |
| 12 | Phase 1 readiness (prod prep, Gate 1 script) | — | not started | — |

## Slice details

### 1. Object repository UI — DONE, pushed 2026-12-26
- Branch: feat/am-p1-object-repository (on feat/am-p1-authoring-ui). Head d9b9626.
- Compare: https://github.com/arun-vedan/TestManagement/compare/feat/am-p1-authoring-ui...feat/am-p1-object-repository
- PR body: /private/tmp/claude-501/-Users-arunganesha-srckubetest/bada8e10-b75d-4d24-a2ee-332f750565b9/scratchpad/pr-am-p1-object-repository.md
- Design: docs/superpowers/specs/2026-12-26-am-p1-object-repository-design.md
- Rulings (in requirements doc): own page not workbench module; element identity fixed (locators only); delete of a used
  element allowed after UI confirmation; OR-03 met by reference.
- Deferred minors: counts fetched per application at load; "Used by" test ids not links (workbench has no deep link);
  locator rows keyed by index; tree count cached 30 s vs fresh detail count; usageCounts no .lean(); long comment line.
- Live on merge: automationService (usage steps + counts route), frontend (page + editor New element).

### 2. Record from a test case — DONE, pushed 2026-12-26
- Branch: feat/am-p1-record-from-case (on feat/am-p1-object-repository). Head f68836a.
- Compare: https://github.com/arun-vedan/TestManagement/compare/feat/am-p1-object-repository...feat/am-p1-record-from-case
- PR body: /private/tmp/claude-501/-Users-arunganesha-srckubetest/bada8e10-b75d-4d24-a2ee-332f750565b9/scratchpad/pr-am-p1-record-from-case.md
- Design: docs/superpowers/specs/2026-12-26-am-p1-record-from-case-design.md
- Rulings (in requirements doc): record jobs + browser review/save; secrets never sent; data value into every dataset row
  or new bound dataset; record only on own local runner; base64 recording; PERSONAL RUNNERS (refines AM-06: authors
  register own local runner that takes only their record jobs).
- Deferred minors: failed final complete only logged; replay `data` "<" mangled; any author can stop others'
  recordings; e2e saves by hand (dataset path unit+browser only); no runners screen (slice 8).
- Live on merge: frontend Record button (hidden without orchestrator); Kong path /api/v1/recordings. Orchestrator not deployed.
- New e2e: `npm run e2e:record-case` (run it in later slices too).
- Note: backend/testPlanExecutionService in the worktree needs `npm install --no-package-lock` (done) for its live suites.

### 3. Editor depth (AD-04–07) — DONE, pushed 2026-12-26
- Branch: feat/am-p1-editor-depth (on feat/am-p1-record-from-case). Head 07abbc8.
- Compare: https://github.com/arun-vedan/TestManagement/compare/feat/am-p1-record-from-case...feat/am-p1-editor-depth
- PR body: /private/tmp/claude-501/-Users-arunganesha-srckubetest/bada8e10-b75d-4d24-a2ee-332f750565b9/scratchpad/pr-am-p1-editor-depth.md
- Design: docs/superpowers/specs/2026-12-26-am-p1-editor-depth-design.md
- Rulings (in requirements doc): step groups = automation of shared steps, expanded at queue time; wait behind Advanced,
  fixed waits ≤60 s linted >10 s; count on first locator; capture into vars; new keywords Playwright-only until slice 10.
- Deferred minors: lint noise for groups (env/no-assertion/vars inside groups); older agents can claim new-keyword
  jobs (no keyword:* capabilities); fixed wait ignores cancel; expect.value raw error on non-inputs; save doesn't warn
  on wrong-app group / missing params; element usage ignores groups. SLICE 10 MUST add "new keywords on Selenium" lint.
- Live on merge: automationService group routes + new keywords on save; frontend editor rows, Insert value, Advanced,
  Automate on shared steps.

### 4. Data and browsers (PB-06, PB-04) — DONE, pushed 2026-12-26
- Branch: feat/am-p1-data-browsers (on feat/am-p1-editor-depth). Head 55303f2.
- Compare: https://github.com/arun-vedan/TestManagement/compare/feat/am-p1-editor-depth...feat/am-p1-data-browsers
- PR body: /private/tmp/claude-501/-Users-arunganesha-srckubetest/bada8e10-b75d-4d24-a2ee-332f750565b9/scratchpad/pr-am-p1-data-browsers.md
- Design: docs/superpowers/specs/2026-12-26-am-p1-data-browsers-design.md
- Rulings (in requirements doc): one job per dataset row in a batch, each its own iteration row; named runs get
  missing iteration rows; data values travel with results; headed is a run setting, browsers routed by capability.
- Deferred minors: same-iteration double-delivery race; results not grouped by run (20-row cap); dataset-loading /
  stale row choice; unchecked headed = runner default; older agents ignore viewport/locale; claimed batch jobs not
  cancelled on partial failure; results.api shared test case vanishes by its last test (investigate).
- Live on merge: testPlanExecutionService consumer batches + partial unique index automationBatchId + enrichment guard
  + runs-for-case; frontend Run panel options.
- Local: Playwright Firefox + WebKit installed in ~/Library/Caches/ms-playwright.

### 5. Evidence (PB-03, RS-02, GV-02, RS-03)
- Branch: feat/am-p1-evidence (on feat/am-p1-data-browsers).
- Next step: design. S3-compatible object storage (MinIO locally) behind a config switch OFF by default (prod change +
  cost → owner); agent captures screenshot, DOM snapshot, console and network (and Playwright trace) on failure,
  uploads via short-lived presigned URLs issued by the orchestrator; retention per project; evidence on each step in
  results; secrets masked in logs and screenshots (GV-02); "Raise defect" from a failed step, pre-filled (RS-03).

## Tooling (scratchpad, session bada8e10)
- swap-to-branch.sh / restore-main.sh / kong-probe.sh + kong-paths.txt + kong-baseline-main.txt
- bc/ Playwright browser-check config + specs (or.spec.ts s1, rc.spec.ts s2 with agent-driver.ts + fixture.ts, dp.spec.ts s3 + run-agent.ts, db.spec.ts s4) (run from frontend with NODE_PATH=$PWD/node_modules, SHOTS=..., .env.test loaded)
- Dev server: `set -a; . /Users/arunganesha/srckubetest/frontend/.env.development; set +a; BROWSER=none PORT=3000 npx craco start` in worktree frontend.
