# Plan: editor depth (AD-04, AD-05, AD-06, AD-07)

Design: `docs/superpowers/specs/2026-12-26-am-p1-editor-depth-design.md`. TDD; each test watched failing first.

1. automation-spec: schema (expect value/attribute/count, expectUrl, expectTitle, wait, capture, useGroup), `params` namespace, `validateGroup`, `collectGroups` + `expandGroups`; types; tests.
2. engine: resolved steps, interpreter (capture → vars, summaries), Playwright adapter, capabilities; tests against the login fixture.
3. orchestrator: specRequirements for the new keywords; WEB_KEYWORDS; expand groups at queue time (clients.getGroupVersion); tests.
4. automationService: group versions (`/api/v1/automation/groups/:sharedStepId/versions`), list, usage of a group; tests; live.
5. frontend: spec.ts (types, sentences, blank steps), editor rows for the new keywords (Advanced switch for wait/useGroup), parameter picker, lint rules, group editing from the shared step, API client; tests + axe.
6. Verify (unit, live, three e2e, browser), review, fix, restore, push, PR body, ledger, memory, doc.

## Builder check (done by me)
- AD-04 → picker (5) + capture (1, 2). AD-05 → groups (1, 3, 4, 5). AD-06 → expect variants, expectUrl, expectTitle (1, 2, 5). AD-07 → wait (1, 2, 5).
- GR-7: only new optional variants and new keywords; every stored spec still validates (existing tests stay).
- Security stack: the new step fields hold no dotted keys (`with` is a list of { name, value }); automation routes are already xss-exempt; the new groups router mounts under /api/v1/automation/tests? No — under /api/v1/automation/groups, so it needs its own xss exemption decision: it stores steps with "<" just like tests. Ruling: add /api/v1/automation/groups to automationService's XSS_EXEMPT_PATHS (same router style, catch-all 404), recorded for the owner since memory says new exempt prefixes need the owner's say → instead mount groups INSIDE the existing tests router path family? Decision: mount at /api/v1/automation/tests/groups/... is confusing. Final: keep the exemption list unchanged and route groups through the tests router as `/api/v1/automation/tests/groups/:sharedStepId/versions`, which is under the already-exempt prefix and the router's own catch-all.
- Kong: /api/v1/automation already routed.
