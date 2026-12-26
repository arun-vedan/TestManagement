# Plan: record from a test case (RC-01, RC-04, RC-05)

Design: `docs/superpowers/specs/2026-12-26-am-p1-record-from-case-design.md`. TDD throughout; each test watched failing first.

1. orchestrator: Job model additive fields (kind, targetRunnerId, record, recordedLines, recording, stopRequested).
2. orchestrator: clients.listElements (objectRepo list with the caller's token) + unit test.
3. orchestrator: recordings controller + router (create / get / stop), mounted in server.js, Kong route for /api/v1/recordings. Unit tests.
4. orchestrator: claim targeting + payload; `/agent/jobs/:id/recording`; complete for record jobs (base64 decode, validate, no resultState); stale rule. Unit tests.
5. orchestrator live suite `recordings.api.test.js`.
6. engine: `PlaywrightEngine.attach(page)` + test.
7. agent: client (claim kind, recordingProgress, complete with recordingBase64); session options (mute, skip initial open, page access); `runRecordJob` with merge + replay + progress; tests.
8. frontend: api methods; `recording/merge` helpers (apply plan: rename on 409, dataset extend/create); RecordPanel (setup, live, review, save); AutomationTab Record button. Tests + axe.
9. e2e: a new `e2e:record-case` script (e2e/record-from-case.ts).
10. Verify (unit, live, e2e, browser), review, fix, restore, push, PR body, ledger, memory, doc.

## Builder check (done by me)
- RC-01 → 3, 4, 7, 8 (button, runner, environment URL, headed browser). RC-04 → 8 (dataset columns; secrets as names). RC-05 → 3 (insertAfter), 7 (replay + merge).
- Security stack: names travel in lists; the recording is base64 so "<" and dotted keys survive; lines are display-only.
- Tenant scope: create checks the runner is in the caller's project; claim filters by the runner's project and target; agent routes stay owned-job only.
- Production: only frontend changes go live (Record hidden where runners are unavailable, as Run is). orchestrator not deployed.
- Kong: /api/v1/recordings must be added to kong.yml alongside /api/v1/jobs (JWT plugin), or the browser gets 404.
