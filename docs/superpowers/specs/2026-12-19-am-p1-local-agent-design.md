# Automation Phase 1, slice 1: the local agent

Date: 2026-12-19. Status: proposed (owner approval pending).
Requirements: "Test Automation Module — Requirements" (Claude Doc), EX-05, EX-06, EX-07, GV-02, NFR multi-tenancy.
Builds on Phase 0: `automation/engine`, `backend/shared/automation-spec`, `backend/orchestratorService` (branch `feat/am-phase0`).

## Intent

A test written as a srckube/v1 spec can be queued in srckube and run on a tester's own machine by a
local agent, with step results flowing back while it runs. Phase 1 is no-code first; the recorder and
the scheduled runs both need this agent, so it comes first. The owner chose this order on 2026-12-19.

**Success:** a runner registered in a project picks up a job queued in that project, replays it on
Chromium with the Phase 0 engine, reports each step as it finishes, and the job ends passed. Twenty
queued jobs in a row all pass through the real stack (Kong, Keycloak, orchestrator, agent).

## Goals

1. **Job queue** (EX-05) in orchestratorService. A user queues a job carrying a validated spec, a
   snapshot of its elements, environment values and one data row. Jobs belong to a project.
2. **Agent protocol** (EX-05, "runners pull, never listen"). The agent makes only outbound HTTPS
   requests: heartbeat, claim a job (long-poll), report a step, complete the job.
3. **Capability routing** (EX-07). A job lists the capabilities it needs; only a runner whose
   registered capabilities include all of them can claim it.
4. **Cancel** (EX-06). A user cancels a queued or running job; a running job stops after its current
   step and keeps the steps already reported.
5. **Secrets stay on the runner** (GV-02). A job carries `${secret.*}` references, never values. The
   agent resolves them locally, and the interpreter masks them before anything is reported.
6. **The agent CLI**, `automation/agent`: runs one job at a time until stopped.

## Non-goals (later slices)

- Binding results to a test run (`Run-N`, EX-01) and to test cases. That needs specs stored per test case
  in automationService first. Job results live on the job until then.
- Environments and encrypted secrets stored in srckube (EX-03). Values come inline on the job; secrets
  come from the agent's machine.
- Uploading evidence. Screenshots stay on the agent's machine; the job records their file names and sizes.
  The S3 evidence store is its own work.
- Schedules, CI triggers, parallel workers and retries (EX-02, EX-04), self-hosted pools, WebSocket live
  view, recorder, UI.
- Deploying the orchestrator to production (owner decision 2026-12-19: not before AM-06 permissions).

## Anti-goals

- A runner token that works outside its own project, or that could reach any route other than the agent's.
- A secret value reaching the server, a log, an audit record or a step report.
- A job claimed by two runners.
- A job left "running" forever after its agent dies.

## Constraints

- **Repo conventions:** `projectId` on every collection, set only from verified identity, never from a body.
  Every user route goes through `keycloak.protect()`, then `requireProjectScope()`, then `authorize()`.
  Schema changes are additive only.
- **Kong** is DB-less with the `jwt` plugin on every route. The precedent for machine credentials is
  WP-032/WP-033: a route with `anonymous: apikeys-anonymous` that Kong waves through, and the service
  authenticates. The credential travels in its own header, not `Authorization`.
- **CI has no MongoDB.** Unit tests use the in-memory store pattern of Phase 0; live suites run against
  the local stack through Kong (GR-6).
- **Shared tree:** declare file lanes, `git diff --cached --stat` before every commit, announce Kong and
  container restarts.

## Approaches considered

### Transport: how the agent talks to the orchestrator

| Option | Trade-off |
|---|---|
| **HTTP long-poll (chosen)** | Stateless, so any orchestrator instance can answer. It goes through Kong and corporate proxies like any other API call, and live suites can drive it with axios. Cancel reaches the agent at the next step boundary, in the response to that step's report. |
| WebSocket from agent to orchestrator | Instant push, and a live view could reuse it. But it needs connection state on one orchestrator instance, reconnect logic, and Kong WebSocket routing. Some corporate proxies break it. Worth adding later for the live view; not needed to run jobs. |

### Queue storage

| Option | Trade-off |
|---|---|
| **MongoDB `jobs` collection (chosen)** | The job is a durable record anyway: steps, status, who ran it. It is project-scoped like every collection and adds no new infrastructure. A claim is one atomic compare-and-set (`findOneAndUpdate` on `status: 'queued'`), so two runners cannot claim one job. |
| Redis list or stream (Phase 0's skeleton comment suggested Redis) | Faster wake-up, but a second copy of every job's state, and Redis in this stack is configured for events, not durability. Can be added later as a wake-up signal in front of Mongo without changing the protocol. |

### Runner authentication

| Option | Trade-off |
|---|---|
| **Runner token in `X-Runner-Token` on an `anonymous` Kong route (chosen)** | Reuses the WP-033 pattern exactly. Uses the `srk_rnr_` token Phase 0 already issues and stores as a SHA-256 hash. Verified against the database on every request, with no cache, so deregistering a runner revokes it at once (WP-032's rule). |
| A Keycloak client per runner (client credentials) | Kong's strict JWT check would stay on, but every registration would have to create a Keycloak client: admin rights for the orchestrator, and a second place to revoke. |
| A WP-032 API key | Bound to a project but not to a runner. It could not record who claimed a job, and it carries scopes meant for CI ingest. |

## Design

### Data: `jobs` collection (orchestratorService, database `srckube-orchestrator`)

| Field | Notes |
|---|---|
| `id`, `jobId` | `getNextSequence(db, 'job')`; `JOB-n`. Unique with `projectId`. |
| `projectId` | Required, indexed. From the verified scope on create. |
| `status` | `queued`, `running`, `passed`, `failed`, `cancelled`, `error`. |
| `spec` | The srckube/v1 spec, validated by `validateSpec` on create (400 with the field errors). |
| `elements` | `[{ name: "Login.Email", locators: Locator[] }]`, a list because the standard security stack deletes dotted keys from request bodies and Mongo refuses them as field names; the agent receives it as a map on claim. Every element the spec names must be present (400 otherwise). Snapshot at queue time, so the run does not change if the object repository changes mid-run. |
| `env`, `data` | Lists of `{ name, value }` (text), for the same reason; maps on claim. Every `${env.*}` and `${data.*}` the spec uses must be present (400 otherwise). |
| `browser` | `chromium` (default), `firefox`, `webkit`. |
| `requiredCapabilities` | Derived on create, never from the body: `engine:playwright`, `browser:<browser>`. |
| `runnerId` | The runner that claimed it. |
| `steps` | `[{ index, keyword, summary, status, durationMs, error? }]`, appended as reported. |
| `error`, `evidence` | Final error, if any; `[{ kind, name, contentType, bytes }]`, metadata only. |
| `cancelRequested` | Set by cancel on a running job. |
| `queuedAt`, `startedAt`, `finishedAt`, `lastReportAt` | Times. `lastReportAt` drives the stale-job rule. |
| `createdBy`, `updatedBy`, timestamps | As the runner model. |

The runner model gains a `tokenHash` index (additive) so token lookup is indexed.

### User routes: `/api/v1/jobs` (Kong strict jwt)

All go through `protect()`, then `requireProjectScope()`, then `authorize()`, scoped to `req.projectScope.projectId`.

- `POST /` (write): queue a job. Body: `spec`, `elements`, `env`, `data`, `browser`. Any other field is ignored, including `projectId`, `status` and `secrets`. Audited.
- `GET /` (read): list, newest first; `?status=` filter.
- `GET /:jobId` (read): one job with its steps.
- `POST /:jobId/cancel` (write): a queued job becomes `cancelled` now; a running job gets `cancelRequested`. A finished job returns 409. Audited.

### Agent routes: `/api/v1/agent` (Kong jwt with `anonymous: apikeys-anonymous`)

`requireRunner` middleware:
1. Reads `X-Runner-Token`.
2. Hashes it and looks the runner up by `tokenHash` with no cache.
3. Responds 401 with one message for every failure.
4. Sets `req.runner`.

Every query is scoped to `req.runner.projectId`, never to a header or body. Every write updates `lastSeenAt`.

- `POST /heartbeat` returns `{ runnerId, projectId, capabilities }`.
- `POST /jobs/claim` with body `{ waitMs ≤ 25000 }`:
  1. Finds the oldest queued job in the runner's project whose `requiredCapabilities` are all in the runner's capabilities.
  2. Claims it with `findOneAndUpdate({ _id, status: 'queued' }, { status: 'running', runnerId, startedAt })`. A lost race tries the next candidate.
  3. Responds 200 with `{ jobId, spec, elements, env, data, browser }`.
  4. With nothing to claim, it re-checks every 250 ms until `waitMs`, then responds 204.
- `POST /jobs/:jobId/steps` with one step record:
  - Accepted only when the job is `running` and claimed by this runner; otherwise 409.
  - Responds with `{ cancel: cancelRequested }`.
- `POST /jobs/:jobId/complete` with `{ status: passed|failed|cancelled|error, error?, evidence? }`:
  - Same ownership rule. Sets `finishedAt`.
  - A job with `cancelRequested` ends `cancelled` whatever the agent says, unless it says `error`.

**Stale jobs:** the rule runs on every claim and every job read. A running job with no report for 5 minutes becomes `error` with the message "The runner stopped reporting". Its runner's later reports get 409.

### Engine change (`automation/engine`, AM-03 follow-on)

`RunOptions` gains `onStep?(record: StepRecord): Promise<{ cancel?: boolean } | void>`.
- The interpreter awaits it after each step. The record it receives is already masked.
- If it returns `cancel: true` and steps remain, the run stops with status `cancelled`.
- An error thrown by `onStep` fails the run as `error` (the report could not be delivered), and `stop()` still runs.

### Agent CLI (`automation/agent`, TypeScript)

```
srckube-agent --server https://srckube.example/ [--headed] [--output-dir DIR] [--once]
```

- **Token:** from `SRCKUBE_RUNNER_TOKEN` or `--token-file` (refused if readable by group or others on POSIX). Never a command-line argument, so it cannot appear in `ps`.
- **Secrets:** each `${secret.NAME}` resolves from `SRCKUBE_SECRET_NAME`, upper-cased, with `.` and `-` turned into `_`. A missing one fails that step as `unresolved` and names the reference, never a value.
- **Loop:** heartbeat at start and every 30 s. Claim with a long-poll. Run the job with `runSpec` and `PlaywrightEngine`, reporting each step through `onStep`. Complete the job. Repeat. `--once` exits after one job, for tests.
- **Errors:** a network error backs off 1, 2, 4, up to 30 s. On a 401 the agent exits with code 2 and "This runner's token was rejected (deregistered?)".
- **SIGINT/SIGTERM:** a running job is completed as `error` "The agent was stopped" before exit.
- **Output:** screenshots go to `--output-dir` (default `~/.srckube/agent/runs/<jobId>`). Their names and sizes are reported.
- **Logging:** one line per job and per step, already masked.

### Kong

The file lane is `srckube-kong/kong.yml`; the Kong restart is announced. Two routes are added to the existing `orchestratorService` service:
- `/api/v1/jobs`, strict jwt.
- `/api/v1/agent`, jwt with `anonymous: apikeys-anonymous`.

The same throwaway-Kong check as Phase 0 applies:
- Every existing path is unchanged.
- `/api/v1/jobs` gives 401 without a token.
- `/api/v1/agent` reaches the service and gives the service's own 401.

## Testing

- **Unit, orchestrator:** job model; job routes (validation, ignored fields, scope, cancel rules); agent routes (token rules, capability match, claim race with two concurrent claims, ownership 409s, cancel flag, stale rule). All use the in-memory store and stub middleware that records order.
- **Unit, engine:** `onStep` order, masking, cancel and error, with the fake engine.
- **Unit, agent:** the agent loop against an in-process fake orchestrator, with the real engine and the login fixture. Covered: a pass, a failure with evidence metadata, cancel mid-run, a missing secret, a 401 exit, retry on network error, and SIGTERM completing as error.
- **Live, through Kong:**
  1. Register a runner, queue a job, run the agent with `--once`; the job passes with 5 steps.
  2. Tenant isolation: a runner from project B cannot claim, report on or complete project A's jobs, and cannot see them.
  3. The token is revoked on deregistration.
  4. Cancel mid-run.
- **Replay proof:** 20 jobs queued and run through the real stack, all passed, output pasted.

## Left to the builder

- File layout inside each package, following Phase 0's.
- Wording of error messages, in the Phase 0 sentence style.
- Polling and backoff constants within the numbers above.

## Open (owner)

- AM-06: the runner permissions. Until then, queueing and cancelling use `write` and reading uses `read`, with a TODO, as Phase 0 did.
- AM ids for this slice: the Phase 1 work-package numbers are the owner's. This doc uses requirement ids.
