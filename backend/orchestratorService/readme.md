# orchestratorService

The automation orchestrator (AM-05, EX-05). It holds the runner registry, the job queue people use, and the protocol the local agent (`automation/agent`) uses to pull and run jobs. It also keeps each environment's run settings and sealed secrets (AM-16), and sends finished stored-test results to testPlanExecutionService's runs (RS-01). Schedules come later. It is not deployed to production yet (owner decision, 2026-12-19).

## For people (Keycloak): `keycloak.protect()` → `requireProjectScope()` → `authorize()`

| Route (through Kong) | Action | Does |
|---|---|---|
| `POST /api/v1/runners` | manage_runners | Registers a runner `{ name, kind: local \| self-hosted, capabilities: [...] }`. Returns `registrationToken` once; only its SHA-256 hash is stored. |
| `GET /api/v1/runners` | read | Lists the project's runners. |
| `GET /api/v1/runners/:runnerId` | read | One runner, such as `RNR-3`; 404 outside the project. |
| `DELETE /api/v1/runners/:runnerId` | manage_runners | Deregisters the runner, which revokes its token at once. |
| `POST /api/v1/jobs` | run_automation | Queues a job: `{ spec, elements: [{ name, locators }], env: [{ name, value }], data: [{ name, value }], browser }`. The spec is validated (400 with field errors), and every element, env and data value it references must be present. `${secret.*}` needs no value on the job. Add `environmentId` to run against an environment (below). |
| `POST /api/v1/jobs` (stored) | run_automation | Queues a stored test: `{ testCaseId, version?, environmentId?, env, data, browser }`. The spec (latest version unless `version` is given) comes from automationService and the current locators from objectRepo, asked with the caller's token; the job is a snapshot and records `testCaseId`, `automationVersion` and the test case's summary. Add `testExecutionId` (a run's id) to have the result fill that run's row for the test case: 404 when the run isn't in the project, 400 when it has no row for the case. 404 when the case has no automated test; 400 when an element is missing from the object repository; 502 when either service cannot be reached. |
| `GET /api/v1/jobs` | read | The project's jobs, newest first; `?status=queued`. |
| `GET /api/v1/jobs/:jobId` | read | One job with its step results. |
| `POST /api/v1/jobs/:jobId/cancel` | run_automation | A queued job is cancelled now; a running one stops after its current step; a finished one is 409. |

| `GET /api/v1/run-environments` | read | Every environment's run settings in the project: `{ environmentId, protected, variables, secrets: [{ name, updatedAt, updatedBy }] }`. Never a secret value. |
| `GET /api/v1/run-environments/:environmentId` | read | One environment's settings. An environment with none reads as the defaults. |
| `PUT /api/v1/run-environments/:environmentId` | author_automation | `{ protected?, variables?, confirmUrl? }`. Changing `protected` also needs `manage_secrets`. Changing a protected environment's variables, or `confirmUrl: true`, also needs `run_protected_environments`. 404 unless releaseService has the environment in the project. |
| `PUT /api/v1/run-environments/:environmentId/secrets/:name` | manage_secrets | `{ value }`, 1–4000 characters: sealed, then stored. Answers the settings without values. |
| `DELETE /api/v1/run-environments/:environmentId/secrets/:name` | manage_secrets | Removes the secret. 404 if there is none. |

`elements`, `env` and `data` are lists, not maps, because names such as `Login.Email` contain dots: the standard security stack deletes dotted keys from request bodies, and Mongo refuses them as field names.

## For runners: `X-Runner-Token`

Kong passes `/api/v1/agent` through with the jwt plugin's `anonymous` consumer (the WP-033 pattern). `requireRunner` then checks the token against the database on every request, with no cache. Every query is scoped to the runner's own project.

| Route | Does |
|---|---|
| `POST /api/v1/agent/heartbeat` | Returns `{ runnerId, projectId, capabilities }`; marks the runner online. |
| `POST /api/v1/agent/jobs/claim` | `{ waitMs ≤ 25000 }`. Long-poll: the oldest queued job whose `requiredCapabilities` the runner has, or 204. |
| `POST /api/v1/agent/jobs/:jobId/steps` | One step result; the reply says `{ cancel }`. 409 unless the job is running on this runner. |
| `POST /api/v1/agent/jobs/:jobId/secrets` | AM-16: `{ secrets: [{ name, value }] }` for the job's `secretNames`, decrypted now. 409 unless the job is running on this runner. A secret deleted since queueing is left out. |
| `POST /api/v1/agent/jobs/:jobId/complete` | `{ status, error?, evidence? }`. A job a user cancelled ends `cancelled` unless the agent reports `error`. |

A running job with no report for 5 minutes becomes `error` ("The runner stopped reporting"). A sweeper applies that rule every 15 seconds across all projects, as well as on every claim and read.

Registering, deleting, queueing and cancelling are audited. Registering and deleting a runner need `manage_runners` (managers and admins). Queueing and cancelling need `run_automation` (contributors and up). Reads need `read`.

## Environments (AM-16, EX-03)

An environment's name and URL live in releaseService (`/api/v1/environments`). The orchestrator keeps what a run needs from it, against its id:
- whether it is protected;
- its variables;
- its secrets, sealed with service-core's `encryptSecret` (AES-256-GCM, WP-140), bound to `orchestrator:project:<p>:environment:<e>:secret:<name>`.

When a job names `environmentId`:
- its `env` starts with `baseUrl` (the environment's URL) and the variables;
- the body may add names but never replace one of them, so nobody can point an environment's secrets at another host;
- a protected environment needs `run_protected_environments`, and its releaseService URL must still be the one confirmed when it was protected (or since, with `confirmUrl: true`). Otherwise 409. releaseService lets any writer change an environment's URL, and the secrets would follow it;
- the body can never set `baseUrl`;
- the job records `secretNames`, the environment's secrets its spec uses, never a value, and `protectedAtQueue`.

If an environment becomes protected after a job was queued against it, the runner gets 409 instead of its secrets, and the job has to be queued again.

The agent fetches the values while it runs the job. They win over its local `SRCKUBE_SECRET_*` values, which still fill any gap. `/api/v1/run-environments` skips xss-clean's `<` escaping (owner decision, 2026-12-20), so a password holding `<` is stored as typed. The router ends unmatched requests itself.

**Threat notes.**
- Anyone who can author a test and run it against an environment can make the spec send that environment's secrets to a URL of their choosing (an `open` of a literal URL). That's true of any CI system with secrets. Protected environments narrow who can run, not what a spec does, so review specs before running them on protected environments.
- Runners are trusted with their project's secrets, which is why registering one needs `manage_runners`.

The database is `srckube-orchestrator`; the collections are `runners`, `jobs` and `environmentsettings`. Queueing a stored test needs the `automationService` and `objectRepoService` env vars. Environments need `releaseService`, `CREDENTIAL_KEYS` and `CREDENTIAL_ACTIVE_KEY_ID`.

```sh
npm run test:unit   # no stack needed; this is what CI runs
npm test            # also runs the live suites, against Kong on :8000
```

## Results (RS-01, RS-02)

A job queued from a stored test records its result in testPlanExecutionService once it finishes. Inline-spec jobs (editor dry runs) and cancelled jobs record nothing: a No Run would replace the case's last real verdict in coverage, and a cancelled job's steps stay on the job.
- **Where:** the row for its test case in the run it named (`testExecutionId`), or else a new run of its own with `source: 'automation'`.
- **What:**
  - the status: passed → Pass, failed → Fail, error (including a runner that stopped reporting) → Blocked;
  - the duration, start and finish times, and the error;
  - each step's keyword, summary, status, duration and error;
  - the job, automation version, runner, browser and environment;
  - evidence names (there is no evidence store yet).
- **How:** an outbox. A finished stored-test job is `resultState: 'pending'`. `lib/results.js` publishes it on the `automation-result` Redis stream right after completion and every 15 seconds, and marks it `published` once Redis accepts it. While Redis is down, results wait and `resultAttempts` counts the tries. testPlanExecutionService consumes the stream (group `testplanexecutionservice`, read from the start of the stream). It reclaims messages a restarted consumer left unacked, retries transient failures, and dead-letters only events it can never write (a named run or row that has gone). It ignores a job it has already written, so a repeat delivery is harmless. Only the stream writes a run's `source` and automation fields: the client run routes strip them.
- The event never carries env or data values. Step summaries are the ones the agent already masked.
