# User Onboarding Flow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new user never sees "not a member of this project": someone who signs up on their own gets a one-screen setup and becomes admin of their own workspace, and someone who was invited lands in the invited project at the role the admin chose, whether or not they used the invite link. The profile page shows real, editable data.

**Architecture:** A new home resolver at `/` replaces the hard-coded project-1 redirect. It silently claims any pending invites for the user's verified email, then routes to a project the user is actually a member of, or to `/welcome` if there is none. Invite acceptance (link or claim) also makes the user an `org_member` of the project's organization, because `GET /api/v1/projects` is organization-scoped. Profile reads and writes go through a new `/api/v1/users/me` that wraps the Keycloak admin API.

**Tech Stack:** Express + Mongoose (userService), Keycloak admin REST API, React 18 + MUI + react-router v6 (CRA/craco, Jest + Testing Library), Playwright e2e.

**Spec:** The conversation of 2026-11-10 (no separate spec doc). Owner decisions:
1. Invites work like Jira: they are accepted **silently** on first login, with no Join button.
2. A user who signs up on their own becomes **admin** of their own workspace (org_admin of a new Organization, admin of its first Project).
3. Profile **drops mobile number**. It shows name, email, and workspaces/projects with roles.

## Global Constraints

- Email is never editable from the profile, because invites are matched on it.
- Silent invite claiming requires `email_verified !== false` on the caller's token, the same rule as `acceptInvite` ([invites.js:295](../../../backend/userService/controllers/invites.js)).
- An invite only ever raises an existing member's role, never lowers it (the existing `acceptInvite` rule). Claiming must reuse that code, not copy it.
- No navigation anywhere may target `DEFAULT_PROJECT_ID` (project 1) any more. The constant may stay as the axios interceptor's initial value.
- Backend tests are black-box over Kong against live containers (pattern in `backend/userService/__tests__/invites.test.js`), using `createTestPersona` and `fixtureCleanup`.
- Frontend tests mock `../../api/axios` exactly as `Pages/__tests__/acceptInvite.test.tsx` does (keycloak-js is ESM-only under Jest).
- Shared tree: other sessions work in this repo. Before each commit, check `git diff --cached` for other sessions' staged files, and stage only your own paths.

## Review Focus

1. **Invited user who was never added to the org:** a user who accepted an invite before this change is still not an `org_member`, so their project list stays empty. Re-running `backfillOrgMembers.mongo.js` fixes this. Task 1 includes the run and a check.
2. **The org-scoped list includes projects the user is not a member of:** the home resolver must pick a project whose `members[]` contains the caller's `sub`, not just `projects[0]`. This is tested in Task 4.
3. **Claim fails (network, 5xx) on login:** home must still route. A claim failure is swallowed and logged. Tested in Task 4.
4. **Org key collision on /welcome:** two people both call their workspace "Acme". The org key is globally unique and a duplicate returns 400 "Duplicate field value entered", so welcome retries once with a random suffix. Tested in Task 5.
5. **Stale display name after a profile edit:** `getKeycloakUser` caches `kcidentity:<sub>` for an hour, so `PUT /users/me` must delete that key. Tested in Task 3.

---

### Task 1: Invite acceptance also grants organization membership

**Files:**
- Create: `backend/userService/utils/orgMembership.js`
- Modify: `backend/userService/controllers/invites.js` (`acceptInvite`)
- Test: `backend/userService/__tests__/invites.test.js`

**Interfaces:**
- Produces: `ensureOrgMember(organizationId: ObjectId|string, userId: string): Promise<boolean>`. It adds `{ userId, role: 'org_member' }` if absent, never changes an existing role, and returns true if it added the member. Implement it as a single `Organization.updateOne({ _id, 'members.userId': { $ne: userId } }, { $push: … })` so it is race-safe.

- [ ] **Step 1: Write the failing test**, in the existing "accept" describe block: `it('after accepting, the invitee sees the project in GET /api/v1/projects')`. An admin invites a fresh persona, the persona accepts, then the persona's `GET /api/v1/projects` response `data` contains an entry with `id === project.id`.
- [ ] **Step 2: Run it.** `cd backend/userService && npx jest __tests__/invites.test.js -t "sees the project"`. Expected: FAIL (empty list).
- [ ] **Step 3: Implement `ensureOrgMember`** and call it in `acceptInvite` after `project.save()` with `project.organizationId`.
- [ ] **Step 4: Run the whole invites suite.** Expected: PASS.
- [ ] **Step 5: Backfill existing invitees.** Run `backend/shared/scripts/backfillOrgMembers.mongo.js` inside the mongodb container, following the script header's instructions. Before and after the run, count the org members of an org that has an invite-accepted project member; expect the count to grow or stay the same. Record the before/after counts in the commit message.
- [ ] **Step 6: Commit.** `fix(invites): accepting an invite also joins the project's organization`

### Task 2: `POST /api/v1/invites/claim` accepts every pending invite for my email

**Files:**
- Modify: `backend/userService/controllers/invites.js`, `backend/userService/routes/invites.js`, `backend/userService/openapi.yaml`
- Test: `backend/userService/__tests__/invites.test.js` (new describe `claim`)

**Interfaces:**
- Consumes: `ensureOrgMember` (Task 1).
- Produces:
  - `POST /api/v1/invites/claim` (keycloak.protect, no body) returns `200 { success: true, data: { joined: Array<{ projectId: number, projectName: string, role: string }> } }`.
  - Internal `applyInvite(req, invite, callerSub): Promise<{ projectId, projectName, role } | null>`. This is the existing membership/role-raise/save/audit block moved out of `acceptInvite`. It returns null when the project is missing or archived. `acceptInvite` keeps its 410 messages by checking for those cases before calling it.

Rules: find `Invite.find({ email: callerEmail, status: 'pending', expiresAt: { $gt: now } })`. If there is no email or `email_verified === false`, return `200 { joined: [] }`, not an error, because this runs on every login. Expired, revoked and archived-project invites are skipped silently. Audit `after.via` is `'invite_claim'`.

- [ ] **Step 1: Write failing tests:**
  - `claims a pending invite: joined has the project at the invited role, and the invite is now accepted`
  - `claims two invites to two projects in one call (joined.length === 2)`
  - `skips an expired invite (backdateInvite): joined is [], invite stays pending`
  - `skips a revoked invite`
  - `does not demote: an existing admin with a pending viewer invite stays admin`
  - `is idempotent: a second claim returns joined: []`
  - `a persona with no invites gets 200 { joined: [] }`
- [ ] **Step 2: Run them.** `npx jest __tests__/invites.test.js -t claim`. Expected: FAIL (404 route).
- [ ] **Step 3: Extract `applyInvite`**, refactor `acceptInvite` to use it, add `claimInvites`, and route `/claim` before `/accept`. Document the route in openapi.yaml.
- [ ] **Step 4: Run the whole invites suite.** Expected: all PASS, including the existing accept tests.
- [ ] **Step 5: Commit.** `feat(invites): claim pending invites for the caller's verified email`

### Task 3: `GET`/`PUT /api/v1/users/me`

**Files:**
- Modify: `backend/userService/utils/keycloakAdmin.js`, `backend/userService/controllers/users.js`, `backend/userService/routes/users.js`, `backend/userService/openapi.yaml`
- Create test: `backend/userService/__tests__/usersMe.test.js`

**Interfaces:**
- Produces:
  - `keycloakUpdateUserNames(userId: string, { firstName: string, lastName: string }): Promise<void>`. It GETs the full representation, merges in the two names, and PUTs to `/admin/realms/{realm}/users/{id}`, because Keycloak's PUT replaces omitted attributes.
  - `GET /api/v1/users/me` returns `{ id, username, email, emailVerified, firstName, lastName, organizations: [{ _id, name, key, role }], projects: [{ id, _id, name, key, organizationId, role }] }`. Organizations come from `Organization.find({ 'members.userId': sub })` and projects from `Project.find({ 'members.userId': sub })`, with the caller's own role in each.
  - `PUT /api/v1/users/me` with body `{ firstName, lastName }` trims both values. firstName must be 1–100 characters and lastName 0–100 characters (400 otherwise). Any other field, including `email`, is ignored. On success it deletes `kcidentity:<sub>` from redis and returns the same shape as GET.

- [ ] **Step 1: Write failing tests:**
  - `GET returns the persona's email and its project with role admin` (the persona creates an org and project first)
  - `PUT updates names; a following GET returns them`
  - `PUT ignores email: email unchanged after PUT { email: 'x@evil.invalid', firstName: 'A' }`
  - `PUT rejects an empty firstName with 400`
  - `PUT invalidates the identity cache: a co-member's GET /users/kcUser?id=<sub> returns the new firstName immediately`
- [ ] **Step 2: Run them.** `npx jest __tests__/usersMe.test.js`. Expected: FAIL (404).
- [ ] **Step 3: Implement** `keycloakUpdateUserNames`, `getMe`, `updateMe`, and the routes `router.route('/me').get(keycloak.protect(), getMe).put(keycloak.protect(), updateMe)`. Before writing, confirm the `node-microservice` client has the `manage-users` role, since today it only reads. If it doesn't, add the role in the realm, update the realm export under `deploy/`, and run `deploy/verify-realm-export.py`.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(users): /users/me profile read and name update`

### Task 4: Home resolver replaces the project-1 redirect

**Files:**
- Create: `frontend/src/Pages/home.tsx`, `frontend/src/Pages/__tests__/home.test.tsx`, `frontend/src/lastProject.ts`
- Modify: `frontend/src/api/projectApi.ts`, `frontend/src/App.tsx` (`/` route), `frontend/src/Layouts/LegacyRedirect.tsx`, `frontend/src/Layouts/ProjectRouteLayout.tsx`, `frontend/src/Pages/dashboard/index.tsx:90`, plus the existing tests `__tests__/appRouting.test.tsx` and `Layouts/__tests__/ProjectRouteLayout.test.tsx`

**Interfaces:**
- Consumes: `POST /api/v1/invites/claim` (Task 2).
- Produces:
  - `claimInvites(): Promise<{ projectId: number; projectName: string; role: ProjectRole }[]>` in projectApi.ts.
  - `lastProject.ts` with `getLastProjectId(): number | null` and `setLastProjectId(id: number): void`. Storage key `srckube.lastProjectId`; reads and writes are wrapped in try/catch.
  - `Home` (default export of `Pages/home.tsx`) reads an optional `?next=/path-within-project` (default `/dashboard`). It calls `claimInvites()`, catching and logging any failure, then `getProjects()`, and keeps only the projects whose `members` include `keycloak.tokenParsed.sub`. Then:
    - no such projects: `<Navigate to="/welcome" replace>`
    - the last-used id is in the list: go to that project
    - otherwise: go to the lowest-id project in the list

    Navigation targets `/projects/${id}${next}`. A spinner shows while loading.
- Rewiring:
  - `/` renders `<Home />`.
  - `LegacyRedirect` navigates to `/?next=${encodeURIComponent(to)}${search-preserved}` instead of using `getCurrentProjectId()`.
  - `ProjectRouteLayout`: a malformed id goes to `/`, and a valid id calls `setLastProjectId(projectId)`.
  - Dashboard `!role` state: the message becomes "You don't have access to this project." with a `Button` "Go to my projects" linking to `/`.

- [ ] **Step 1: Write failing tests** in `home.test.tsx`. Mock `claimInvites` and `getProjects`, and mock `../keycloak` with `tokenParsed.sub = 'me'`.
  - `no member projects → /welcome` (getProjects returns one project whose members exclude 'me')
  - `one member project → /projects/7/dashboard`
  - `last-used project 9 is a member project → /projects/9/dashboard`
  - `last-used project the user left → falls back to lowest member id`
  - `claim rejects → still routes by getProjects`
  - `calls claimInvites before getProjects` (assert the order with `mock.invocationCallOrder`)
  - `?next=/settings/members is preserved`
- [ ] **Step 2: Run them.** `cd frontend && CI=true npx craco test src/Pages/__tests__/home.test.tsx`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `lastProject.ts`, `claimInvites`, `Home`, and the rewiring above. Update `appRouting.test.tsx` and `ProjectRouteLayout.test.tsx` wherever they assert a redirect to `/projects/1/...`; the expectation becomes `/` (Home).
- [ ] **Step 4: Run the full suite.** `cd frontend && CI=true npx craco test`. Expected: PASS. `grep -rn "DEFAULT_PROJECT_ID" frontend/src --include=*.tsx` shows no navigation uses.
- [ ] **Step 5: Commit.** `feat(onboarding): land users on a project they belong to, or /welcome`

### Task 5: `/welcome` first-run workspace setup

**Files:**
- Create: `frontend/src/Pages/welcome.tsx`, `frontend/src/Pages/__tests__/welcome.test.tsx`, `frontend/src/utils/slugKey.ts`
- Modify: `frontend/src/App.tsx` (route `/welcome`)

**Interfaces:**
- Consumes: `getOrganizations`, `createOrganization`, `createProject` (projectApi.ts), `seedSampleProject(projectId)` (sampleProjectApi.ts).
- Produces:
  - `orgKeyFrom(name: string): string`: lowercase, runs of non-`[a-z0-9]` become `-`, leading/trailing `-` trimmed, max 32 characters, falls back to `workspace` if empty.
  - `projectKeyFrom(name: string): string`: uppercase initials of the words, or the first 4 letters of a single word, 2–6 characters, falls back to `PRJ`.

Page: heading "Set up your workspace". The fields are Workspace name, required, prefilled with `"<given_name>'s workspace"` from the token, and Project name, required. The keys show as editable helper text that auto-follows the names until the user edits them. There is a checkbox "Add sample data so I can look around", unchecked by default, and a "Create workspace" button.

On submit:
1. If `getOrganizations()` already returns an org where the user is org_admin, reuse it and hide the workspace field.
2. Otherwise call `createOrganization`. On a 400 whose message contains "Duplicate", retry once with the key plus `-` and 4 random `[a-z0-9]`.
3. Call `createProject`, then optionally `seedSampleProject`, showing its progress.
4. Navigate to `/projects/${id}/dashboard`.

Errors show in an `Alert` and leave the form editable.

- [ ] **Step 1: Write failing tests:**
  - `slugKey`: `orgKeyFrom('Acme  QA!') === 'acme-qa'`, `orgKeyFrom('***') === 'workspace'`, `projectKeyFrom('Mobile Banking App') === 'MBA'`, `projectKeyFrom('Apollo') === 'APOL'`.
  - `welcome`:
    - `creates org then project and navigates to its dashboard`
    - `reuses an existing org_admin org and hides the workspace field`
    - `retries once with a suffixed key on duplicate org key`
    - `seeds the sample project only when the box is checked`
    - `shows the server error and stays on the page when createProject fails`
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** `slugKey.ts`, `welcome.tsx`, and the route. Visual direction: centered card, same width as `acceptInvite.tsx` (max 520).
- [ ] **Step 4: Run the full frontend suite.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(onboarding): first-run workspace setup at /welcome`

### Task 6: Real profile page

**Files:**
- Modify: `frontend/src/Pages/profile.tsx` (full rewrite), `frontend/src/api/projectApi.ts` (or a new `api/userApi.ts`)
- Create test: `frontend/src/Pages/__tests__/profile.test.tsx`

**Interfaces:**
- Consumes: `GET`/`PUT /api/v1/users/me` (Task 3).
- Produces: `getMe(): Promise<Me>` and `updateMe(p: { firstName: string; lastName: string }): Promise<Me>` in `api/userApi.ts`, plus `interface Me` matching Task 3's response shape.

The page uses `MainLayout` and has three parts:
1. A header card with an initials avatar (MUI `Avatar`), the full name and the email.
2. An "Details" section with First name and Last name `TextField`s, the email read-only with the helper text "Used to match project invitations", and Save/Cancel buttons enabled only when something changed. On save it calls `keycloak.updateToken(-1)` so the navbar picks up the new name.
3. A "Workspaces & projects" list: each org with its role chip, and its projects nested underneath with role chips, where each project links to `/projects/:id/dashboard`.

A "Change password" link goes to `keycloak.createAccountUrl()` or the realm's account console. The mobile field and the `profileIcon.png` placeholder are removed.

- [ ] **Step 1: Write failing tests:**
  - `renders the name, email and project roles from getMe` (no "Full Name" placeholder text present)
  - `email field is read-only`
  - `Save is disabled until a name changes; saving calls updateMe with trimmed values and shows a success message`
  - `shows an error Alert when updateMe rejects`
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full frontend suite.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat(profile): real profile with editable name and workspace roles`

### Task 7: End-to-end journeys

**Files:**
- Create: `frontend/e2e/specs/onboarding.spec.ts`

**Interfaces:**
- Consumes: `createE2EPersona` / `deleteE2EPersona` (`e2e/auth/persona.ts`), and everything above.

- [ ] **Step 1: Write the specs:**
  - `self-signup: a fresh persona opening / lands on /welcome, creates "E2E Co" / "Pilot", and arrives at /projects/<id>/dashboard with no "don't have access" text; /profile lists Pilot as admin`
  - `invited without the link: an admin invites the persona's email by API, the persona opens / and lands on that project's dashboard; /profile shows the invited role; the project appears on /projects`
- [ ] **Step 2: Run them.** `cd frontend && npx playwright test e2e/specs/onboarding.spec.ts`. Expected: PASS. If something fails, date the failing code before blaming this change (see the memory note on unattributed e2e failures).
- [ ] **Step 3: Commit.** `test(e2e): onboarding journeys for self-signup and invited users`
