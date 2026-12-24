// End-to-end proof for the recorder (RC-01 – RC-04) through the real stack:
// Kong, Keycloak, testRepoService, objectRepo, automationService, the
// orchestrator and the local agent.
//
//   1. Checks Keycloak hands out a device sign-in code for mern-app (the
//      interactive sign-in itself needs a person, so it stops there).
//   2. Creates a test case and one element, Login.Email, in a new application.
//   3. Records the login on the fixture in headless Chromium, driven by real
//      input events: Email marked as Data, the password (a secret by itself),
//      a select, Sign in, and an Assert on the banner. Then saves it.
//   4. Reads it back: version 1, the expected six steps, four new elements,
//      Login.Email reused, the password nowhere.
//   5. Stores the password as a secret of a new environment (AM-16), queues the
//      saved test by testCaseId against that environment, and lets the agent
//      run it with NO local secrets: the value must come from the environment.
//   6. Removes everything it created. Exits 1 on any failure.
//
// Needs TEST_KEYCLOAK_CLIENT_SECRET (as the live suites do), the stack on
// TEST_BASE_URL (default http://localhost:8000) and Keycloak on
// TEST_KEYCLOAK_URL (default http://localhost:8080).

import axios from 'axios';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PlaywrightEngine } from '@srckube/automation-engine';
import { runAgent } from '../src/agent';
import { OrchestratorClient, Completion } from '../src/client';
import { envSecrets } from '../src/secrets';
import { automationRuns } from './automationRuns';
import { RecordingSession } from '../src/record/session';
import { httpApi } from '../src/record/command';
import { saveRecording, startState } from '../src/record/save';
import { TokenSource } from '../src/record/deviceLogin';
import { startLoginApp } from '../../engine/fixtures/login-app/server';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getServiceToken } = require('../../../backend/shared/test-utils/getServiceToken');

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const KEYCLOAK_URL = process.env.TEST_KEYCLOAK_URL || 'http://localhost:8080';
const PROJECT = '1';
const PASSWORD = `pw-${Date.now().toString(36)}-rec`;
const EMAIL = 'ann@example.com';

let failures = 0;
function check(ok: boolean, what: string, detail?: unknown) {
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures += 1;
}

async function main(): Promise<number> {
  const device = await axios.post(
    `${KEYCLOAK_URL}/realms/srckube/protocol/openid-connect/auth/device`,
    new URLSearchParams({ client_id: 'mern-app' }).toString(),
    { headers: { 'content-type': 'application/x-www-form-urlencoded' }, validateStatus: () => true }
  );
  check(device.status === 200 && typeof device.data.user_code === 'string', 'Keycloak issues a device sign-in code for mern-app', device.status);

  const tokens: TokenSource = { token: () => getServiceToken() };
  const api = httpApi(BASE_URL, PROJECT, tokens);
  const raw = axios.create({ baseURL: BASE_URL, headers: { 'X-Project-Id': PROJECT }, validateStatus: () => true });
  raw.interceptors.request.use(async (config) => {
    config.headers.Authorization = `Bearer ${await getServiceToken()}`;
    return config;
  });

  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-rec-e2e-'));
  const cleanups: Array<() => Promise<unknown>> = [];
  const app = await startLoginApp({ email: EMAIL, password: PASSWORD });
  const application = `rec-fixture-${Date.now()}`;
  try {
    const tc = await raw.post('/api/v1/testrepo', { TestCaseSummary: 'e2e recorded login test', TestCaseDescription: 'Created and removed by record-replay' });
    if (tc.status !== 201) throw new Error(`Creating the test case answered ${tc.status}: ${JSON.stringify(tc.data)}`);
    const testCaseId: string = tc.data.data.TestCaseId;
    cleanups.push(() => raw.delete(`/api/v1/testrepo/${tc.data.data._id}`));
    const email = await raw.post('/api/v1/objectrepo/elements', { application, page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }] });
    if (email.status !== 201) throw new Error(`Creating Login.Email answered ${email.status}`);
    cleanups.push(() => raw.delete(`/api/v1/objectrepo/elements/${email.data.data.elementId}`));

    // Record.
    const { baseVersion, existing } = await startState(api, testCaseId, application);
    check(baseVersion === 0 && existing.length === 1, `start: ${testCaseId} has no automation yet, 1 known element`, { baseVersion, existing: existing.length });
    const lines: string[] = [];
    const session = new RecordingSession({ testCaseId, application, baseUrl: app.url, startUrl: `${app.url}/login`, existing, headless: true, log: (l) => void lines.push(l) });
    const page = await session.start();
    const toolbar = (action: string) => page.click(`#srckube-recorder [data-action=${action}]`);
    await page.fill('#email', EMAIL);
    await page.waitForTimeout(400);
    await toolbar('data');
    await page.fill('#srckube-recorder [data-field=column]', 'email');
    await toolbar('ok');
    await page.fill('#password', PASSWORD);
    await page.selectOption('#remember', { label: '30 days' });
    await page.click('button[type=submit]');
    await page.waitForSelector('[data-testid=banner]');
    await toolbar('assert');
    await page.click('[data-testid=banner]');
    await toolbar('contains');
    for (let i = 0; i < 100 && session.result().spec.steps.length < 6; i += 1) await page.waitForTimeout(50);
    await toolbar('stop');
    await session.done;
    await session.stop();
    for (const l of lines) console.log(`  rec | ${l}`);

    const result = session.result();
    const saved = await saveRecording(api, { testCaseId, application, baseVersion, recording: session.steps, result, outputDir, noSave: false });
    for (const e of result.newElements) {
      const created = await raw.get(`/api/v1/objectrepo/elements?application=${application}&page=${e.page}`);
      const found = (created.data.data || []).find((x: { name: string }) => x.name === e.name);
      if (found) cleanups.push(() => raw.delete(`/api/v1/objectrepo/elements/${found.elementId}`));
    }
    check(saved.version === 1 && saved.conflict === undefined, `saved ${testCaseId} version ${saved.version}`, saved);

    // Read back.
    const back = await raw.get(`/api/v1/automation/tests/${testCaseId}`);
    const expected = [
      { open: { url: '${env.baseUrl}/login' } },
      { fill: { element: 'Login.Email', value: '${data.email}' } },
      { fill: { element: 'Login.Password', value: '${secret.loginPassword}' } },
      { select: { element: 'Login.RememberMeFor', option: '30 days' } },
      { click: { element: 'Login.SignIn' } },
      { expect: { element: 'Home.Banner', contains: `Welcome, ${EMAIL}` } }
    ];
    check(JSON.stringify(back.data.data.spec.steps) === JSON.stringify(expected), 'the stored steps are the recorded ones', back.data.data.spec.steps);
    const all = await raw.get(`/api/v1/objectrepo/elements?application=${application}`);
    const names = (all.data.data as { page: string; name: string }[]).map((e) => `${e.page}.${e.name}`).sort();
    check(JSON.stringify(names) === JSON.stringify(['Home.Banner', 'Login.Email', 'Login.Password', 'Login.RememberMeFor', 'Login.SignIn']), 'Login.Email reused, four elements created', names);
    const everything = JSON.stringify([back.data, all.data, lines, fs.readFileSync(saved.file, 'utf8')]);
    check(!everything.includes(PASSWORD), 'the password is in nothing stored, logged or written');

    // Replay through the orchestrator and the agent.
    const reg = await raw.post('/api/v1/runners', { name: `rec-e2e-${Date.now()}`, kind: 'local', capabilities: ['engine:playwright', 'browser:chromium'] });
    if (reg.status !== 201) throw new Error(`Runner registration answered ${reg.status}`);
    cleanups.push(() => raw.delete(`/api/v1/runners/${reg.data.data.runnerId}`));
    const leftover = await raw.get('/api/v1/jobs?status=queued');
    for (const j of leftover.data.data || []) await raw.post(`/api/v1/jobs/${j.jobId}/cancel`, {});
    // AM-16: the environment carries the base URL and the password.
    const environment = await raw.post('/api/v1/environments', { name: `rec-e2e ${Date.now()}`, url: app.url });
    if (environment.status !== 201) throw new Error(`Creating the environment answered ${environment.status}`);
    const environmentId: string = environment.data.data._id;
    cleanups.push(() => raw.delete(`/api/v1/environments/${environmentId}`));
    const sealed = await raw.put(`/api/v1/run-environments/${environmentId}/secrets/loginPassword`, { value: PASSWORD });
    check(sealed.status === 200 && !JSON.stringify(sealed.data).includes(PASSWORD), 'the password is stored as the environment secret loginPassword, and not echoed', sealed.status);
    cleanups.push(() => raw.delete(`/api/v1/run-environments/${environmentId}/secrets/loginPassword`));
    const job = await raw.post('/api/v1/jobs', { testCaseId, environmentId, data: [{ name: 'email', value: EMAIL }] });
    if (job.status !== 201) throw new Error(`Queueing answered ${job.status}: ${JSON.stringify(job.data)}`);
    check(JSON.stringify(job.data.data.secretNames) === '["loginPassword"]', `${job.data.data.jobId} names the environment secret it needs`, job.data.data.secretNames);
    const client = new OrchestratorClient(BASE_URL, reg.data.registrationToken);
    const controller = new AbortController();
    const complete = client.complete.bind(client);
    client.complete = async (jobId: string, c: Completion) => {
      await complete(jobId, c);
      controller.abort();
    };
    const exit = await runAgent({
      client,
      engineFactory: () => new PlaywrightEngine(),
      // No local secrets: the password must arrive from the environment.
      secrets: envSecrets({}),
      outputDir,
      headed: false,
      once: false,
      signal: controller.signal,
      claimWaitMs: 2000,
      log: () => undefined
    });
    const ran = (await raw.get(`/api/v1/jobs/${job.data.data.jobId}`)).data.data;
    const marks = ran.steps.map((s: { status: string; summary: string }) => `${s.status === 'passed' ? '✓' : '✗'} ${s.summary}`);
    for (const m of marks) console.log(`  run | ${m}`);
    check(exit === 0 && ran.status === 'passed' && ran.steps.length === 6 && ran.automationVersion === 1, `${ran.jobId} replayed the recording: ${ran.status}`, { status: ran.status, error: ran.error });
    check(!JSON.stringify(ran).includes(PASSWORD), 'the job record holds no password');
    const { runs: made } = await automationRuns(raw, [ran.jobId]);
    for (const r of made) cleanups.push(() => raw.delete(`/api/v1/testexecution/${r._id}`));
    const row = made[0] && made[0].TestCases[0];
    check(Boolean(row) && row.TestCaseId === testCaseId && row.TestStatus === 'Pass', `${ran.jobId}'s result reached a run: ${row ? row.TestStatus : 'none'}`, made);
    check(!JSON.stringify(made).includes(PASSWORD), 'the run holds no password');
  } finally {
    for (const undo of cleanups.reverse()) await undo().catch(() => undefined);
    await app.close();
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
  console.log(failures === 0 ? 'record-replay: all checks passed' : `record-replay: ${failures} check(s) failed`);
  return failures === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
