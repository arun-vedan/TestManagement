# srckube-agent

The local agent (EX-05). It runs queued srckube tests on your own machine: it asks the orchestrator for work, replays each test in a browser with the automation engine, and reports every step as it finishes. It only makes outbound requests, so it works behind a firewall and against internal environments.

## Run it

1. Register a runner in your project (`POST /api/v1/runners` with capabilities `["engine:playwright", "browser:chromium"]`) and keep the `registrationToken` it returns. It is shown once.
2. Put the token in a file only you can read, or in the environment:

   ```sh
   printf '%s' "$TOKEN" > ~/.srckube/runner-token && chmod 600 ~/.srckube/runner-token
   ```

3. Give the agent the secrets your tests use. A job queued against an environment brings that environment's stored secrets: the agent fetches them for that job only, and they win. Anything else is read locally: `${secret.loginPassword}` from `SRCKUBE_SECRET_LOGINPASSWORD`, upper-cased, with `.` and `-` as `_`. Secret values are masked in every step report and log line, and the agent never sends one anywhere. If fetching an environment's secrets fails, the job ends as an error rather than falling back to a local value.
4. Start it:

   ```sh
   cd automation/agent && npm ci
   SRCKUBE_SECRET_LOGINPASSWORD=... npm start -- --server https://srckube.example --token-file ~/.srckube/runner-token
   ```

| Option | Does |
|---|---|
| `--server <url>` | The srckube address (through Kong). Required. |
| `--token-file <file>` | Reads the runner token; refused unless `chmod 600`. Otherwise `SRCKUBE_RUNNER_TOKEN` is used. The token is never accepted as an argument. |
| `--headed` | Shows the browser while tests run. |
| `--once` | Exits after one job. |
| `--output-dir <dir>` | Where failure screenshots go; default `~/.srckube/agent/runs/<jobId>`. Only their names and sizes are reported. |

Ctrl-C stops the agent at the next step boundary; a job cut short is reported as an error ("The agent was stopped"). A step can take up to its 10 s timeout, so give the agent at least that long to stop (for example `docker stop -t 15`); if it is killed first, the job becomes an error after 5 minutes without reports. Exit codes: 0 stopped, 2 token rejected (runner deregistered), 64 bad options.

## Recording a test (RC-01 – RC-04)

```bash
srckube-agent record TC-12 --app web-shop --url https://shop.example.com \
  --server https://api.vedan.io --keycloak https://auth.vedan.io
```

1. **Sign in.** A browser window opens to sign you in (Keycloak device sign-in). It closes once you're signed in. With `SRCKUBE_ACCESS_TOKEN` set, this step is skipped.
2. **Record.** A second window opens on `--url`. Use the application as usual. Each step prints in the terminal as it is captured:
   - clicks;
   - typing (one step per field, with the final value);
   - choosing an option in a list;
   - Enter or Escape in a field;
   - typing an address into the address bar.
3. **Use the toolbar** at the top right:
   - **Assert**: click an element, then choose *Is visible*, or *Contains* with text you can edit.
   - **Pause / Resume.**
   - **Data**: the last typed value becomes `${data.<column>}`. The typed value is kept only as a sample.
   - **Secret**: the last typed value becomes `${secret.<name>}`.
   - **Stop.**

   Password fields become secrets by themselves. Their values never leave the page.
4. **Stop, close the window, or press Ctrl+C.** The recording is written to `~/.srckube/agent/recordings/TC-12.recording.json`, with no secrets. Then it is saved:
   - new elements go to the object repository;
   - the steps become a new version of TC-12's automated test.

   An element that is already in the object repository is reused. A new element keeps only locators that were checked on the page, best first: role and name, test id, label, text, css, xpath. If someone saved TC-12 while you recorded, nothing is overwritten. The command exits 2 and points to the file.

Not recorded yet, and listed in the toolbar and the summary when they happen: file uploads, new tabs and windows, actions inside frames, and dialogs. `--no-save` only writes the file.

## Develop

```sh
npm test        # fake orchestrator in-process, real engine on headless Chromium
npm run e2e     # 20 queued jobs through the real stack (see e2e/queue-replay.ts)
```

Tests compile the engine from source; `npm run build` needs the engine built first (`cd ../engine && npm run build`).
