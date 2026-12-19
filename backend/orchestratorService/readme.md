# orchestratorService

The automation orchestrator (AM-05). In Phase 0 it holds the runner registry and nothing else: no job queue, no runner WebSocket, no schedules and no secrets. Those come with AM-16.

| Route (through Kong) | Action | Does |
|---|---|---|
| `POST /api/v1/runners` | write | Registers a runner `{ name, kind: local \| self-hosted, capabilities: [...] }`. Returns `registrationToken` once; only its SHA-256 hash is stored. |
| `GET /api/v1/runners` | read | Lists the project's runners. |
| `GET /api/v1/runners/:runnerId` | read | One runner, such as `RNR-3`; 404 outside the project. |
| `DELETE /api/v1/runners/:runnerId` | delete | Deregisters the runner, which revokes its token. |

- Every route runs `keycloak.protect()`, then `requireProjectScope()`, then `authorize()`.
- Every collection carries `projectId`.
- Registering and deleting are audited.
- Registration should require a "manage runners" permission. Until AM-06 defines it, registration uses `write` and deletion uses `delete`.

The database is `srckube-orchestrator`, and the collection is `runners`.

```sh
npm run test:unit   # no stack needed; this is what CI runs
npm test            # also runs the live suites, against Kong on :8000
```
