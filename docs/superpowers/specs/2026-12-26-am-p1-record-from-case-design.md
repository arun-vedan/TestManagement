# Automation Phase 1, slice 2: record from a test case (RC-01, RC-04, RC-05)

**Status:** approach chosen by me under the 2026-12-26 programme brief. Stacked on `feat/am-p1-object-repository`.
**Requirements:** RC-01 start recording from a test case, a browser opens on the environment's base URL; RC-04 typed
values become dataset columns or secrets in one action (passwords masked automatically); RC-05 resume recording in the
middle of a test (insert at step N).

## Why
The recorder exists only as a terminal command (`srckube-agent record TC-n --app … --url … --server …`) with a device
sign-in. A tester who doesn't code never gets there. Its data columns stay in a local JSON file and are never written to
the test case's dataset, and a recording always starts from an empty test.

**Success:** on TC-12's Automation tab a contributor presses **Record**, picks "Asha's laptop" (their running agent)
and the Staging environment, and chooses "after step 3". A browser opens on their laptop on Staging, replays steps 1–3,
and then records. The tab lists each recorded step live. They press **Stop and review**. The tab shows the new steps, two
new elements, a data column `email` with its sample value, and a secret `loginPassword` to set on the environment. They
press **Save as version 5**: the elements are created, `email` is added to TC-12's dataset, and version 5 holds steps
1–3, the recorded steps, then the old steps 4 onwards.

## Approach (my ruling, for the owner to check)
**A recording is a job of kind `record`, queued through the orchestrator to one runner the user picks. The agent records
and hands back the result; the browser reviews it and saves it with the user's own token.**

Considered:
- **A (chosen): record jobs to a chosen runner, review and save in the browser.** It reuses the queue, the runner token
  and the long-poll. No user credential reaches the agent, and the user reviews before anything is saved.
- B: the agent saves directly. That needs a delegated user token on the runner (a new trust channel), and a
  non-technical user gets no review step.
- C: a browser extension. Out of scope: the owner already decided "local agent first".

Cost if wrong: the review step is one extra click, and record jobs share the jobs collection (separated by `kind`).

## Design

### orchestratorService (not deployed: nothing here goes live on merge)
- **Job model, additive fields:**
  - `kind`: `'run' | 'record'`, default `'run'`;
  - `targetRunnerId`: only that runner may claim the job;
  - `record`: `{ application, url, insertAfter, baseVersion }`;
  - `recordedLines`: the live step sentences, capped at 500;
  - `recording`: the result, `{ spec, newElements, samples, notes, fragile }`;
  - `stopRequested`.
- **`POST /api/v1/recordings`** (`author_automation`), body
  `{ testCaseId, runnerId, application, environmentId? , url?, insertAfter?, data? }`:
  - The runner must belong to the project, be online, and have been seen in the last 2 minutes. Otherwise 409 "… is not online".
  - The base URL is the environment's URL, as for runs: protected environments need `run_protected_environments`, and an unconfirmed URL change gives 409. Without an environment, `url` must be http(s). One of the two is required.
  - The latest stored version (if any) is fetched with the caller's token. `insertAfter` must be 0..its step count; the default is the step count, which means "at the end".
  - The application's elements are snapshotted, so the agent can deduplicate (OR-04) and replay the first steps. A new objectRepo list call is made with the caller's token.
  - env comes from the environment, and `secretNames` are those its first `insertAfter` steps use. The first data row comes from the body (`data`: the browser reads the case's dataset).
  - Audit `recording create`.
- **`GET /api/v1/recordings/:jobId`** (`read`): the job, including `recordedLines` and `recording`.
- **`POST /api/v1/recordings/:jobId/stop`** (`author_automation`): sets `stopRequested`. The agent ends the session and returns what it recorded.
- **Cancel** reuses `POST /api/v1/jobs/:jobId/cancel`. It discards the recording.
- **Claim:** `targetRunnerId: { $in: [null, runnerId] }`. A record job is never taken by another runner, and run jobs (null) behave as before.
  - Its payload adds `kind`, `record`, and `existing` (the snapshot).
- **`POST /agent/jobs/:jobId/recording`** (runner, its own running job), body `{ lines?: string[] }`:
  - appends the lines and refreshes `lastReportAt`, so a long recording is not stale;
  - answers `{ stop, cancel }`.
- **Complete:** a record job completes `passed` with `recordingBase64` (ruling 6). The spec is validated, `newElements` checked (page/name pattern, 1–10 locators), and `samples` `{ column, value }` capped.
  - Record jobs never set `resultState`, because a recording is not a test result. The stale rule also skips `resultState` for them.
- Lists stay lists: no element or column name is used as a key.

### Agent
- **The claim loop** branches on `kind`. `runRecordJob`:
  1. Starts a `RecordingSession` with `existing`, `baseUrl`, a headed browser (always), and `startUrl` = the base URL.
  2. If `insertAfter > 0`, replays steps 1..N in the same page with the engine attached to it (`PlaywrightEngine.attach(page)`), while the session ignores page events.
     - Secrets come from `POST /agent/jobs/:id/secrets` and env from the job, exactly as for runs.
     - A failed replay step ends the job as `error` with "Step k could not be replayed: …".
  3. Records. Each new step line is sent with `/recording`, batched every second. An answer of `stop` ends the session, and `cancel` ends it without a result.
  4. Builds the final spec, `steps[0..N) + recorded + steps[N..)`, and completes with the recording.
     - It drops the recording's own initial `open` when resuming, because the replay already navigated.
- The terminal `record` command is unchanged.

### Frontend
- **`AutomationTab`:** a **Record** button for `author_automation`, hidden where runners are unavailable (the same rule as Run).
- **`RecordPanel`** (a dialog):
  - **Setup:**
    - runner: online runners only, with the reason when there are none;
    - environment, or a URL;
    - application: prefilled from the latest version, otherwise free text over known applications;
    - "Where": "At the end" or "After step N" with the step sentence; hidden for a first recording;
    - when the case has a dataset, its first row is sent as `data`.
  - **Recording:** live lines polled every second, with **Stop and review** and **Discard**.
  - **Review:** the merged steps as sentences (new ones marked), new elements, data columns with their sample values, secret names, and notes.
  - **Save as version N+1**:
    1. Create the elements. On 409, rename to the next free `Name2…` and rewrite the steps, as the agent does.
    2. Write the data columns to testRepo (RC-04). If the case is bound to a dataset, add the missing columns, with the sample in every existing row. Otherwise create a dataset "TC-n data" with one row of samples and bind the case to it.
    3. Save the version with `baseVersion`. A 409 keeps the review open and says someone saved meanwhile.
  - **Secrets** are listed with "Set these on the environment in Settings → Environments before running". The values never leave the agent.

### Testing
- **orchestrator unit (memory store):**
  - create: runner offline or of another project, URL or environment required, `insertAfter` bounds, protected environment, snapshot of elements and versions;
  - claim targeting: another runner never gets it, and run jobs are unaffected;
  - `/recording` lines, the cap, stop and cancel;
  - complete validation;
  - no `resultState` for record jobs.
- **orchestrator live:** a record job round trip through Kong with a real runner token. Another project's runner gets nothing.
- **engine unit:** `attach` runs steps on a given page and `stop` leaves it open.
- **agent unit:** `runRecordJob` with a fake session and client:
  - the merge for insertAfter 0, N and the end;
  - replay failure → error;
  - stop and cancel;
  - progress batching.
- **frontend unit:**
  - the RecordPanel setup rules;
  - polling and live lines;
  - review rendering;
  - save order (elements → dataset → version), the rename on 409, dataset create versus extend, the version 409;
  - permissions;
  - an axe check.
- **e2e:** a new `npm run e2e:record-case` script that queues a record job through the API and drives the agent's recorder against the login fixture, then applies the save the UI would. The existing modes stay green.
- **Browser check:** Record from the tab with the real agent against the fixture, Stop, review, save, and see version N+1 and the dataset column.

## Rulings (mine, for the owner to check)
1. **Record jobs plus review in the browser** (above). Cost: one review click; record jobs live in the jobs collection.
2. **Secrets are never sent by the recorder.** A typed password becomes `${secret.name}`, and the review tells the user to
   set it on the environment. Cost if wrong: one extra step per new secret; lint shows it unbound until it is set.
3. **A recorded data value goes into every existing dataset row**, or a new one-row dataset is created and bound. Cost:
   an author edits the other rows by hand afterwards.
4. **The user records only on their own local agent** (runner kind `local`, registered by them); record jobs never go
   to a pool or a colleague's machine. Recording opens a browser there and sends back what is typed. Cost: the user must
   register and run their own agent; a shared demo machine needs each person's own registration.
5. **Replaying steps 1..N uses the environment's values and the dataset's first row.** Cost if wrong: a test whose
   prefix depends on another row needs editing after recording.
6. **The recording travels base64-encoded** (`recordingBase64`, JSON inside) on the agent route. xss-clean and
   mongo-sanitize then cannot alter a recorded "<" or a dotted key, with no new exempt path, which would need the
   owner's say. The orchestrator decodes, validates, and stores it. Cost: express's default 100 kB body limit caps a
   recording at roughly 75 kB of JSON, which is several hundred steps.

7. **Personal runners (refines the owner's AM-06 decision; please check).** AM-06 limits runner registration to
   managers, because a runner claims anyone's jobs and fetches their environment secrets. With I3 (record only on your
   own local runner), contributors could then never record. Now an author may register their own computer as a
   **personal** local runner: it takes only its owner's record jobs, never a run job, so it never sees a run's
   secrets. Pool runners (`self-hosted`) and deleting other people's runners still need `manage_runners`. Cost if
   wrong: contributors can register machines (visible in the runners list); revert by making `POST /runners`
   manage_runners again, which only disables Record for contributors.

## Non-goals
Recording network calls (RC-06), uploads, tabs, frames and dialogs beyond what the recorder already notes, Selenium/IE
recording, and recording in a cloud runner.

## Changes after the whole-branch review (2026-12-26)
- **I1:** an agent older than this slice would run a record job as a test. Record jobs now go only to agents that claim
  with `kinds: ['run','record']`; this agent does.
- **I2:** an abandoned recording held its runner forever. The agent ends a recording after 15 minutes with no recorder
  activity, or 60 minutes in all, keeping what was recorded. The panel discards a queued or running recording when the
  user leaves it.
- **I3:** any author could open a browser on any runner. Only the requester's own `local` runners can record (server 400
  for a pool runner, 403 for someone else's), and the picker lists only those.
- **I4:** a retried save created duplicate elements, and a version conflict could only be retried into another
  conflict. A retry now skips what an earlier attempt saved; a version conflict ends the review with what was kept and
  asks to record again.
- Minors fixed: the "New" range comes from the job's own spec; the saved spec always names this test case and
  application (and the server refuses a recording for another); progress is sent during the replay; a dataset with no
  rows gets one; a record job without settings completes as an error; Discard during a replay ends as cancelled.
