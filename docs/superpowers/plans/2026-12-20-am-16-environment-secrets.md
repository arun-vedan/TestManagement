# AM-16 + EX-03 Environment Secrets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** environments carry base URL, variables and sealed secrets for runs. A run picks one, and its runner fetches the secrets at run time.
**Architecture:** an `EnvironmentSettings` model and routes in orchestratorService, keyed to releaseService environment ids. Jobs take `environmentId`. A runner-token route releases the secrets for a running job. The agent fetches them before running.
**Tech Stack:** Node/Express/Mongoose, jest/supertest, service-core `encryptSecret`/`decryptSecret`; TypeScript agent.
**Spec:** `docs/superpowers/specs/2026-12-20-am-16-environment-secrets-design.md`

## Global Constraints
- Kong prefix `/api/v1/run-environments`. Agent route `POST /api/v1/agent/jobs/:jobId/secrets`.
- Encryption context `orchestrator:project:<projectId>:environment:<environmentId>:secret:<name>`.
- Names `^[A-Za-z][A-Za-z0-9_.-]{0,63}$`. Variable value ≤ 2000 chars. Secret value 1–4000 chars. ≤ 100 of each. `baseUrl` is a reserved variable name.
- Permissions: read; author_automation (+ manage_secrets to change `protected`, + run_protected_environments for a protected environment's variables); manage_secrets for secrets; run_protected_environments to queue on a protected environment.
- GR-7: additive schema only. GR-2: no history rewrites. TDD. Run `git diff --cached --stat` before every commit.

## Review Focus
1. **A secret value leaking into an error message** (a Mongoose validation error echoing the body, a decrypt failure): every error path answers without the value. Tested by sending a known value with an invalid name, and through a decrypt failure with a wrong context.
2. **Body `env` overriding an environment variable** to redirect secrets: 400 (Task 3 test).
3. **A runner fetching secrets for a queued, finished or other-runner job:** 409 (Task 3 test).
4. **Missing `CREDENTIAL_KEYS`:** 500 with the fixed message and no stack (Task 2 test via `env` injection).
5. **A secret deleted after queueing:** the fetch leaves it out, and the agent's local value or `unresolved` takes over (Task 3 and 4 tests).

---

### Task 1: Model and validation
**Files:** create `orchestratorService/models/environmentSettings.js`, `orchestratorService/lib/environmentSettings.js` (validators plus `secretContext(projectId, environmentId, name)`); tests in `__tests__/unit/environmentSettings.test.js`.
**Produces:** `EnvironmentSettings` model; `validateVariables(list) → string|null`; `validateSecretName(name) → string|null`; `validateSecretValue(v) → string|null`; `secretContext(...) → string`; `publicSettings(doc|null, environmentId) → { environmentId, protected, variables, secrets:[{name, updatedAt, updatedBy}] }`.
- [ ] Tests: toJSON never includes `secrets[].value`; validators enforce the limits and reserve `baseUrl`; `publicSettings(null, id)` gives the defaults. RED, then implement, then GREEN. Commit `feat(AM-16): environment settings model and validation`.

### Task 2: Settings routes
**Files:** create `controllers/environmentSettings.js`, `routes/environmentSettings.js`; modify `lib/clients.js` (`getEnvironment(req, id) → { id, name, url } | null`), `server.js` (mount at `/api/v1/run-environments`); test `__tests__/unit/environmentSettingsRoutes.test.js`.
**Consumes:** Task 1. **Produces:** `createEnvironmentSettingsRouter({ protect, scope, authorizeFn, EnvironmentSettings, clients, auditFn, crypto })`, where `crypto = { encryptSecret, decryptSecret }` is injectable.
- [ ] Tests:
  - route order and actions;
  - viewer GET 200 and PUT 403;
  - contributor PUT variables 200, PUT `protected` 403, and variables of a protected environment 403;
  - manager PUT secret 403; admin PUT secret 200, with the store holding `enc:v1:` and no value in the response or audit;
  - DELETE secret, then a second DELETE is 404;
  - unknown environment 404, and a bad id 404;
  - a crypto that throws a config error gives 500 with the fixed message.
  RED, implement, GREEN. Commit `feat(AM-16): routes for an environment's variables, protection and secrets`.

### Task 3: Jobs and the agent's secrets route
**Files:** modify `controllers/jobs.js`, `models/job.js` (`environmentId`, `environmentName`, `secretNames`), `controllers/agent.js`, `routes/agent.js`, `server.js`; tests in `__tests__/unit/jobs.test.js` and `__tests__/unit/agent.test.js`.
- [ ] Tests:
  - `environmentId` builds `env` (`baseUrl` + variables);
  - a body collision gives 400;
  - protected: contributor 403, manager 201;
  - `secretNames` holds only the names that are referenced and held;
  - the job document holds no secret value;
  - an unknown environment gives 404;
  - claim returns `secretNames`;
  - the secrets route returns the values for this runner's running job, gives 409 for a queued job, another runner's job or a finished job, and leaves out a secret deleted since queueing.
  RED, implement, GREEN. Commit `feat(AM-16): runs pick an environment; runners fetch its secrets while running`.

### Task 4: Agent
**Files:** `automation/agent/src/client.ts` (`ClaimedJob.secretNames?: string[]`, `jobSecrets(jobId) → Record<string,string>`), `src/agent.ts`, `src/secrets.ts` (`layeredSecrets(fetched, local)`); tests in `test/` (the fake orchestrator gains the route).
- [ ] Tests:
  - fetched values win over local ones, and local fills a gap;
  - no fetch when `secretNames` is empty;
  - a failed fetch completes the job as error with "Could not fetch the environment's secrets";
  - the fetched value is masked in step reports.
  RED, implement, GREEN (+ tsc). Commit `feat(AM-16): the agent fetches an environment's secrets for the job it runs`.

### Task 5: Wiring and live proof
**Files:** `backend/docker-compose.yml` (orchestrator env), `srckube-kong/kong.yml`, `orchestratorService/readme.md`, `automation/agent/README.md`; new `orchestratorService/__tests__/environmentSettings.api.test.js`; `automation/agent/e2e/record-replay.ts`.
- [ ] Live tests per the spec's Testing section. The e2e replays with the password stored as the environment's secret and an empty local secret set.
- [ ] Announce to peers, especially srckubetest-9d. Swap, then run the unit suites, all live suites and the e2e. Restore and diff the 68 probe paths. Commit `test(AM-16): …` and `feat(AM-16): wire …`.

### Task 6: Record
- [ ] Add a requirements-doc decision row. Run the final whole-branch review (Opus subagent) and do one fix pass. Write the PR body, push, update memory.
