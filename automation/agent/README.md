# srckube-agent

The local agent (EX-05). It runs queued srckube tests on your own machine: it asks the orchestrator for work, replays each test in a browser with the automation engine, and reports every step as it finishes. It only makes outbound requests, so it works behind a firewall and against internal environments.

## Run it

1. Register a runner in your project (`POST /api/v1/runners` with capabilities `["engine:playwright", "browser:chromium"]`) and keep the `registrationToken` it returns. It is shown once.
2. Put the token in a file only you can read, or in the environment:

   ```sh
   printf '%s' "$TOKEN" > ~/.srckube/runner-token && chmod 600 ~/.srckube/runner-token
   ```

3. Give the agent the secrets your tests use. `${secret.loginPassword}` is read from `SRCKUBE_SECRET_LOGINPASSWORD`: upper-cased, with `.` and `-` as `_`. Secrets never leave this machine, and they are masked in every step report and log line.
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

## Develop

```sh
npm test        # fake orchestrator in-process, real engine on headless Chromium
npm run e2e     # 20 queued jobs through the real stack (see e2e/queue-replay.ts)
```

Tests compile the engine from source; `npm run build` needs the engine built first (`cd ../engine && npm run build`).
