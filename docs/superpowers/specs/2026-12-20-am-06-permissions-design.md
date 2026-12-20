# AM-06: the five automation permissions (GV-01)

**Status:** approach chosen by the owner on 2026-12-20 ("Add to role table"). Short design: a small change.
**Requirements:** GV-01 in https://claude.ai/artifact/RwWe7YW6eH8y9TrqdtrfGp · AM-06 in the plan, https://claude.ai/artifact/3zMzRTLuYyvPahdze3B1Jt

## Why
The orchestrator stays out of production until AM-06 is done (owner decision, 2026-12-19). Today the automation routes reuse the generic actions. Queueing a job, cancelling one and registering a runner are all `write`, so every contributor can attach a machine to the project. AM-06 has two parts:
- confirm in production that the realm default-role fix is live;
- define the five permissions GV-01 names.

## Goals
- Five new actions in the shared role table: `author_automation`, `run_automation`, `run_protected_environments`, `manage_runners`, `manage_secrets`.
- The automation routes check them in place of `write` and `delete`.
- The frontend copy of the table stays identical to the backend's.
- Live proof that each role gets exactly what the table says, through Kong, with real users in each role.

## Non-goals
- Grants per member, or custom roles (the owner chose the fixed table).
- Environments (EX-03) and stored secrets (AM-16). `run_protected_environments` and `manage_secrets` are defined now and enforced when those routes exist.
- The legacy `/api/v1/automation` and `/api/v1/objectrepo` routes. They keep `read`, `write` and `delete`.
- Merging, and deploying the orchestrator. The owner holds the merge.

## Anti-goals
- Anyone losing an ability they have today, other than contributors losing runner registration. (Deleting a runner was already `delete`, managers and up, so its audience is unchanged.)
- A second source of truth. Services keep importing `roleCan` from service-core.

## Approaches
1. **Five actions in the shared role table (chosen).** The same mechanism every service already uses. One table, three services' routes, and the RBAC tests.
2. **Grants per member on top of roles.** A project admin could give one contributor `manage_runners`. It needs a member-permissions field, userService routes, a scope-lookup change and a UI. GV-01 doesn't ask for it.
3. **Keycloak roles as permissions.** Dropped. Permissions are scoped to a project, Keycloak roles are realm-wide, and backend code must never rely on user tokens carrying roles (the 2026-11 realm-admin hole).

## The table

| Action | admin | manager | contributor | viewer |
|---|---|---|---|---|
| author_automation | ✓ | ✓ | ✓ | – |
| run_automation | ✓ | ✓ | ✓ | – |
| run_protected_environments | ✓ | ✓ | – | – |
| manage_runners | ✓ | ✓ | – | – |
| manage_secrets | ✓ | – | – | – |

Existing rules hold: a viewer only reads, and an archived project refuses everything except `read` and `manage_project`. Authorize applies the archived rule before the table, so the new actions inherit it.

## Routes

| Route | Today | Now |
|---|---|---|
| automationService `POST /api/v1/automation/tests/:id/versions` | write | author_automation |
| objectRepo `POST /api/v1/objectrepo/elements`, `PUT …/:id` | write | author_automation |
| objectRepo `DELETE …/elements/:id` | delete | delete (unchanged: deleting an element shared by tests stays with managers) |
| orchestrator `POST /api/v1/jobs`, `POST /api/v1/jobs/:id/cancel` | write | run_automation |
| orchestrator `POST /api/v1/runners`, `DELETE /api/v1/runners/:id` | write / delete | manage_runners |
| every GET | read | read |

The agent's own routes (the runner token) don't change. The recorder saves with the tester's token through `author_automation`, which contributors keep.

## Tests
- **service-core unit:** the exhaustive role × action table grows to 10 actions, and gains a check that the expected table names exactly the actions in `ACTIONS`, so an action can't be added without a test. Also: an archived project refuses `run_automation`.
- **Route unit tests** (orchestrator runners and jobs, automationService tests, objectRepo elements): each route asks for its new action. The authorize stub uses the real `roleCan`, so "a contributor registering a runner gets 403" runs against the real table.
- **Frontend unit:** the mirror's table and the same exhaustiveness check.
- **Live, through Kong:** one persona per role on a new project, in each of the three services. Every changed route is allowed or refused exactly as the table says. A shared fixture in `shared/test-utils` creates and removes the org, the project and the personas.

## Realm fix in production
To confirm it, read `default-roles-srckube` and the realm-management role mappings on the production Keycloak. That needs the master-realm admin, whose credentials exist only on the server. My attempt was refused, so the owner runs the read-only commands in the PR body. AM-06 counts as done only when those come back clean.

## Left to the builder
The wording of 403 messages (authorize already writes them from the action name), test names, and the fixture's shape.
