# orchestratorService

The automation orchestrator (AM-05, EX-05). It holds the runner registry, the job queue people use, and the protocol the local agent (`automation/agent`) uses to pull and run jobs. Schedules, environments and stored secrets come later. It is not deployed to production yet (owner decision, 2026-12-19).

## For people (Keycloak): `keycloak.protect()` → `requireProjectScope()` → `authorize()`

| Route (through Kong) | Action | Does |
|---|---|---|
| `POST /api/v1/runners` | manage_runners | Registers a runner `{ name, kind: local \| self-hosted, capabilities: [...] }`. Returns `registrationToken` once; only its SHA-256 hash is stored. |
| `GET /api/v1/runners` | read | Lists the project's runners. |
| `GET /api/v1/runners/:runnerId` | read | One runner, such as `RNR-3`; 404 outside the project. |
| `DELETE /api/v1/runners/:runnerId` | manage_runners | Deregisters the runner, which revokes its token at once. |
| `POST /api/v1/jobs` | run_automation | Queues a job: `{ spec, elements: [{ name, locators }], env: [{ name, value }], data: [{ name, value }], browser }`. The spec is validated (400 with field errors), and every element, env and data value it references must be present. `${secret.*}` needs no value: secrets stay on the runner. |
| `POST /api/v1/jobs` (stored) | run_automation | Queues a stored test: `{ testCaseId, version?, env, data, browser }`. The spec (latest version unless `version` is given) comes from automationService and the current locators from objectRepo, asked with the caller's token; the job is a snapshot and records `testCaseId` and `automationVersion`. 404 when the case has no automated test; 400 when an element is missing from the object repository; 502 when either service cannot be reached. |
| `GET /api/v1/jobs` | read | The project's jobs, newest first; `?status=queued`. |
| `GET /api/v1/jobs/:jobId` | read | One job with its step results. |
| `POST /api/v1/jobs/:jobId/cancel` | run_automation | A queued job is cancelled now; a running one stops after its current step; a finished one is 409. |

`elements`, `env` and `data` are lists, not maps, because names such as `Login.Email` contain dots: the standard security stack deletes dotted keys from request bodies, and Mongo refuses them as field names.

## For runners: `X-Runner-Token`

Kong passes `/api/v1/agent` through with the jwt plugin's `anonymous` consumer (the WP-033 pattern). `requireRunner` then checks the token against the database on every request, with no cache. Every query is scoped to the runner's own project.

| Route | Does |
|---|---|
| `POST /api/v1/agent/heartbeat` | Returns `{ runnerId, projectId, capabilities }`; marks the runner online. |
| `POST /api/v1/agent/jobs/claim` | `{ waitMs ≤ 25000 }`. Long-poll: the oldest queued job whose `requiredCapabilities` the runner has, or 204. |
| `POST /api/v1/agent/jobs/:jobId/steps` | One step result; the reply says `{ cancel }`. 409 unless the job is running on this runner. |
| `POST /api/v1/agent/jobs/:jobId/complete` | `{ status, error?, evidence? }`. A job a user cancelled ends `cancelled` unless the agent reports `error`. |

A running job with no report for 5 minutes becomes `error` ("The runner stopped reporting").

Registering, deleting, queueing and cancelling are audited. Registering and deleting a runner need `manage_runners` (managers and admins). Queueing and cancelling need `run_automation` (contributors and up). Reads need `read`.

The database is `srckube-orchestrator`; the collections are `runners` and `jobs`. Queueing a stored test needs the `automationService` and `objectRepoService` env vars.

```sh
npm run test:unit   # no stack needed; this is what CI runs
npm test            # also runs the live suites, against Kong on :8000
```
