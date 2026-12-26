# Plan: data and browsers (PB-06, PB-04)

Design: `docs/superpowers/specs/2026-12-26-am-p1-data-browsers-design.md`. TDD; each test watched failing first.

1. orchestrator: clients.getTestCaseDataset; jobs create with dataRows/headed/viewport/locale (batch); list by batchId; claim payload; result event fields; tests; live.
2. agent: per-job headed/viewport/locale in the session; tests. Engine: viewport/locale already in SessionConfig.
3. testPlanExecutionService: consumer batch runs + named-run iterations + iterationValues; runs-for-case route; tests; live.
4. frontend: run panel options, batch polling and per-iteration lines, past results grouped by run with iteration labels, lint data rule; tests.
5. Verify (unit, live, 3 e2e, browser incl. Firefox/WebKit), review, fix, restore, push, PR, ledger, memory, doc.

## Builder check (done by me)
- PB-06 → 1, 3, 4. PB-04 → 1, 2, 4. Pick browser/data/named run → 4 (+ 3's runs-for-case).
- Security stack: data values travel as lists of { name, value } (column names may hold dots); iterationValues on the
  run is a Map already used by manual runs; the new read route takes `testCaseId` as a query value, not a dotted key.
- Additive only: new job fields, new run field `automationBatchId` with a partial unique index (covers no existing run).
- testPlanExecutionService goes live on merge: the consumer change must leave single-job events byte-for-byte as before.
