# AM-16 + EX-03: environment variables, protected environments and stored secrets

**Status:** approach chosen by the owner on 2026-12-20 ("Orchestrator holds them"). Stacked on `feat/am-06-permissions`.
**Requirements** (https://claude.ai/artifact/RwWe7YW6eH8y9TrqdtrfGp):
- EX-03: environments hold base URLs, variables and secrets; a run picks one; protected environments need an extra permission.
- GV-02: secrets are encrypted at rest, masked, and never returned by the API.
- GV-03: changes are audited.
- Security NFR: secrets are resolved on the runner at run time.

## Why
Today every value a run needs arrives inline on the job, except secrets. Each runner reads secrets from its own `SRCKUBE_SECRET_*` variables. So a team can't give a shared or CI runner a staging password without editing that machine. And the permission AM-06 defined for protected environments has nothing to check yet. This slice lets a project keep an environment's base URL, variables and secrets in srckube. A run picks the environment by id. Secrets reach only the runner executing that run, and only while it runs.

## Goals
1. **Automation settings per environment.** For each existing releaseService environment, the orchestrator keeps:
   - a `protected` flag;
   - named variables;
   - named secrets, sealed with service-core's `encryptSecret` (WP-140: AES-256-GCM, key ring from `CREDENTIAL_KEYS`).
2. **Queueing with `environmentId`:**
   - the job's `env` is built from the environment: `baseUrl` from its URL, plus its variables;
   - a protected environment needs `run_protected_environments`;
   - secret values never touch the job.
3. **A runner fetches the job's secrets** with its runner token, only while that job runs on it. It gets only the names the spec references and the environment holds. The agent keeps them in memory, and the interpreter masks them like any secret.
4. **No API ever returns a secret value to a person.** Responses and audit events carry names, dates and who changed them.

## Non-goals
- The UI (AM-23 "Settings — environments extension").
- Recording against an environment's URL.
- Auth profiles (AM-13).
- Deploying the orchestrator. The owner still holds the stack.
- Key rotation tooling. WP-140 already re-encrypts lazily, and nothing here changes that.
- Changing releaseService's Environment model. It stays name, description and URL.

## Anti-goals
- A secret value in a job document, a log line, an audit event, a step report, an error message or any response to a person.
- A job queued against an environment whose secrets a request can redirect to another host by overriding its variables.
- A runner of one project, or a runner not executing the job, getting a secret.
- Breaking today's agents. An agent that never fetches keeps working from its local variables.

## Approaches
1. **The orchestrator holds the settings (chosen).** The environment's identity stays in releaseService. The orchestrator stores its automation settings against the environment's id. Decryption happens in the same service that authenticates runners, so no new trust channel is needed.
2. **Extend releaseService's Environment.** One record per environment. But at claim time there's no user token, so the orchestrator would need new service-to-service auth to fetch decrypted secrets.
3. **Secrets stay on runners.** The smallest change. But GV-02's "encrypted at rest" becomes moot, and every CI or shared runner needs its own secret store.

## Design

### Model: `EnvironmentSettings` (orchestrator, collection `environmentsettings`)
`{ projectId: Number, environmentId: String (releaseService _id), protected: Boolean (default false), variables: [{ name, value }], secrets: [{ name, value (enc:v1…), updatedAt, updatedBy }], createdBy, updatedBy, timestamps }`
- Unique index on `(projectId, environmentId)`. Names are stored as lists, because names may contain dots (the security stack deletes dotted keys).
- Encryption context: `orchestrator:project:<projectId>:environment:<environmentId>:secret:<name>`. A sealed value copied to another project, environment or name won't decrypt.
- `toJSON` drops `secrets[].value`, so no response can carry it by accident. The controllers also build responses explicitly.

### Names and values
- Names: `^[A-Za-z][A-Za-z0-9_.-]{0,63}$`, unique within each list.
- Variable values: text up to 2,000 characters.
- Secret values: text, 1–4,000 characters.
- Up to 100 variables and 100 secrets per environment.
- `baseUrl` is reserved: it always comes from the environment's URL, and a variable named `baseUrl` is refused.

### User routes: Kong `/api/v1/run-environments` → orchestrator, strict jwt
Every route is `protect() → scope() → authorize(action)`.

| Route | Action | Does |
|---|---|---|
| `GET /` | read | Every environment's settings in the project: `{ environmentId, protected, variables, secrets: [{ name, updatedAt, updatedBy }] }`. |
| `GET /:environmentId` | read | One environment's settings. An environment with no settings answers the defaults, not 404. |
| `PUT /:environmentId` | author_automation | `{ protected?, variables? }` upsert. Checks the environment exists in releaseService (with the caller's token): 404 if not. Changing `protected` also needs `manage_secrets`. Changing the variables of a protected environment also needs `run_protected_environments`. Audited (`entityType: 'environment-settings'`). |
| `PUT /:environmentId/secrets/:name` | manage_secrets | `{ value }`. Seals and stores, creating or replacing. Checks the environment exists. Audited with the name only. 200 returns the settings without values. |
| `DELETE /:environmentId/secrets/:name` | manage_secrets | 404 if there's no such secret. Audited with the name only. |

`environmentId` must be a 24-character hex id, otherwise 404. A missing `CREDENTIAL_KEYS` gives a 500 with "Secret storage is not configured on this server", never a stack trace or a value.

### Queueing: `POST /api/v1/jobs` gains `environmentId` (inline or stored test)
1. Read the environment from releaseService (`GET /api/v1/environments/:id`, the caller's token): 404 when it doesn't exist in the project. A new `releaseService` client goes beside the existing two.
2. Load its settings (defaults if none). If it's protected and the caller lacks `run_protected_environments`: 403, "<name> is protected: running against it needs run_protected_environments".
3. The job's `env`: `baseUrl` = the environment's URL (when set), then its variables. A name in the body's `env` that the environment already defines is refused with 400, so nobody can point a protected environment's secrets at another host. The body may add other names.
4. The job stores `environmentId` and `environmentName`, plus `secretNames`: the spec's secret names that the environment holds. Values are never stored.
5. Missing secrets don't fail the queue. A runner may still supply them locally, as today.

### The agent route: `POST /api/v1/agent/jobs/:jobId/secrets` (runner token)
- Only for a job that is `running` on this runner in its project. Otherwise 409, the same answer as the step routes, so it doesn't reveal whether a job exists.
- Returns `{ secrets: [{ name, value }] }`: the values for the job's `secretNames`, decrypted now from the current settings. A secret deleted since queueing is left out. The values are never written back anywhere.
- The claim response gains `secretNames`, so an agent fetches only when there's something to fetch.

### Agent
- After claiming, if `secretNames` isn't empty, the agent calls the secrets route once. The run's resolver checks the fetched values first, then the runner's local `SRCKUBE_SECRET_*`. The environment's value wins, because it belongs to the environment the run targets. A local value fills only a name the environment doesn't hold.
- If the fetch fails, the job completes as `error` with "Could not fetch the environment's secrets". Then a run never quietly falls back to a local value meant for another environment.
- The values live only in that job's closure. They're masked in every step report and log line by the existing interpreter path (`sensitive: true`).

### Wiring
- Compose: the orchestrator gets `releaseService: releaseservice:3000`, `CREDENTIAL_KEYS` and `CREDENTIAL_ACTIVE_KEY_ID`.
- Kong: the route `orchestratorRunEnvironmentsRoute` on `/api/v1/run-environments`.
- Readme: the routes, the precedence and the threat note below.

## Threat notes (written into the readme)
- **Specs can exfiltrate secrets.** Anyone who can author a test (`author_automation`) and run it against an environment can make the spec send that environment's secret to a URL of their choosing (`open` a literal URL). That's true of every CI system with secrets. Protected environments narrow who can run, but not what a spec does. Review specs before running them on protected environments.
- **Runners are trusted with their project's secrets.** That's why registering a runner needs `manage_runners`.

## Testing
- **Unit (orchestrator, real `roleCan`, memory store):**
  - the settings routes: each action, defaults, upsert, 404 for an unknown environment, the extra checks for `protected` and for protected variables, name and value limits, reserved `baseUrl`;
  - secrets: sealed in the store (`enc:v1:`), value absent from every response and audit event, delete;
  - jobs: `environmentId` builds env, collision refused, protected gate, `secretNames`, no value stored;
  - agent: secrets only while running on this runner, 409 otherwise, a deleted secret left out.
- **Unit (agent):** fetch-then-local precedence, a fetch failure becomes an error, values masked in reports. Uses the in-process fake orchestrator.
- **Live through Kong (personas):**
  - manager is refused setting a secret (403), admin succeeds;
  - GET never shows the value;
  - the raw Mongo document holds `enc:v1:` and not the value (read through `docker exec` like fixtureCleanup);
  - contributor is refused queueing on a protected environment, manager succeeds;
  - a runner fetches the value for its running job, and gets 409 for another job.
- **e2e (`record-replay`):** the recorded login runs with the password stored as the environment's secret and no local `SRCKUBE_SECRET_*`. It must pass, and the password must appear in nothing stored, logged or written.

## Left to the builder
File split inside the orchestrator, test names, and the wording of 400 messages beyond those fixed above.

## Changes after the whole-branch review (2026-12-20)
- **A protected environment pins its URL.** releaseService lets any writer (contributors too) change an environment's URL, and its secrets would follow `baseUrl`. Protecting an environment records releaseService's URL then. A queue against a protected environment whose URL has since changed gets 409 until someone with `run_protected_environments` sends `PUT … { confirmUrl: true }`. Responses show `confirmedUrl`.
- **`baseUrl` is always reserved** when a job names an environment, even one with no URL.
- **Protection is checked again at run time.** The job records `protectedAtQueue`. If its environment was protected after queueing, the secrets route answers 409 and releases nothing.
- **Settings changes are audited with before and after.** `audit()` stores a summary instead of them, so update events pass none.
