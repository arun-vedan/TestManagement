// End-to-end proof of recording from a test case (RC-01, RC-04, RC-05)
// through the real stack: Kong, Keycloak, testRepoService, objectRepo,
// automationService, releaseService, the orchestrator and the local agent.
//
//   1. Creates a test case whose version 1 opens the login page and fills the
//      email (${data.email}), an environment on the login fixture with the
//      password as its secret, and two runners.
//   2. Starts a recording "after step 2" aimed at runner A, as the Record
//      button does. Runner B's claim gets nothing.
//   3. Runs the agent as runner A. It replays steps 1–2 in its own page; a
//      scripted tester then types the password, picks a select, signs in and
//      asserts the banner. The "UI" polls the live lines and presses Stop.
//   4. Checks the recording: the merged steps, new elements, no password.
//   5. Saves it the way the review does (elements, then version 2 from 1) and
//      runs version 2 on the environment with no local secrets: it passes.
//   6. Removes everything it created. Exits 1 on any failure.

import axios from 'axios';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Page } from 'playwright-core';
import { PlaywrightEngine } from '@srckube/automation-engine';
import { runAgent } from '../src/agent';
import { OrchestratorClient, Completion } from '../src/client';
import { envSecrets } from '../src/secrets';
import { RecordingSession } from '../src/record/session';
import { runRecordJob, replayInPage } from '../src/record/job';
import { automationRuns } from './automationRuns';
import { startLoginApp } from '../../engine/fixtures/login-app/server';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getServiceToken } = require('../../../backend/shared/test-utils/getServiceToken');

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const PROJECT = '1';
const PASSWORD = `pw-${Date.now().toString(36)}-case`;
const EMAIL = 'ann@example.com';

let failures = 0;
function check(ok: boolean, what: string, detail?: unknown) {
  console.log(`${ok ? '✓' : '✗'} ${what}${ok || detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures += 1;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<number> {
  const raw = axios.create({ baseURL: BASE_URL, headers: { 'X-Project-Id': PROJECT }, validateStatus: () => true });
  raw.interceptors.request.use(async (config) => {
    config.headers.Authorization = `Bearer ${await getServiceToken()}`;
    return config;
  });
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-reccase-e2e-'));
  const cleanups: Array<() => Promise<unknown>> = [];
  const app = await startLoginApp({ email: EMAIL, password: PASSWORD });
  const application = `reccase-fixture-${Date.now()}`;
  try {
    // 1. The test case, version 1, the environment and two runners.
    const tc = await raw.post('/api/v1/testrepo', { TestCaseSummary: 'e2e record from case', TestCaseDescription: 'Created and removed by record-from-case' });
    if (tc.status !== 201) throw new Error(`Creating the test case answered ${tc.status}`);
    const testCaseId: string = tc.data.data.TestCaseId;
    cleanups.push(() => raw.delete(`/api/v1/testrepo/${tc.data.data._id}`));
    const emailEl = await raw.post('/api/v1/objectrepo/elements', { application, page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }] });
    if (emailEl.status !== 201) throw new Error(`Creating Login.Email answered ${emailEl.status}`);
    cleanups.push(() => raw.delete(`/api/v1/objectrepo/elements/${emailEl.data.data.elementId}`));
    const v1Steps = [{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: '${data.email}' } }];
    const v1 = await raw.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec: { spec: 'srckube/v1', testCase: testCaseId, application, steps: v1Steps }, baseVersion: 0 });
    if (v1.status !== 201) throw new Error(`Saving version 1 answered ${v1.status}`);
    const environment = await raw.post('/api/v1/environments', { name: `reccase-e2e ${Date.now()}`, url: app.url });
    if (environment.status !== 201) throw new Error(`Creating the environment answered ${environment.status}`);
    const environmentId: string = environment.data.data._id;
    cleanups.push(() => raw.delete(`/api/v1/environments/${environmentId}`));
    await raw.put(`/api/v1/run-environments/${environmentId}/secrets/loginPassword`, { value: PASSWORD });
    cleanups.push(() => raw.delete(`/api/v1/run-environments/${environmentId}/secrets/loginPassword`));
    const runners = [];
    for (const name of ['A', 'B']) {
      const reg = await raw.post('/api/v1/runners', { name: `reccase-e2e-${name}-${Date.now()}`, kind: 'local', capabilities: ['engine:playwright', 'browser:chromium'] });
      if (reg.status !== 201) throw new Error(`Runner registration answered ${reg.status}`);
      cleanups.push(() => raw.delete(`/api/v1/runners/${reg.data.data.runnerId}`));
      runners.push({ runnerId: reg.data.data.runnerId as string, client: new OrchestratorClient(BASE_URL, reg.data.registrationToken) });
    }
    const [a, b] = runners;
    await a.client.heartbeat();
    await b.client.heartbeat();
    const leftover = await raw.get('/api/v1/jobs?status=queued');
    for (const j of leftover.data.data || []) await raw.post(`/api/v1/jobs/${j.jobId}/cancel`, {});

    // 2. Record after step 2 on runner A.
    const started = await raw.post('/api/v1/recordings', { testCaseId, runnerId: a.runnerId, application, environmentId, insertAfter: 2, data: [{ name: 'email', value: EMAIL }] });
    if (started.status !== 201) throw new Error(`Starting the recording answered ${started.status}: ${JSON.stringify(started.data)}`);
    const jobId: string = started.data.data.jobId;
    check(started.data.data.record.url === app.url && started.data.data.record.baseVersion === 1, `${jobId} records ${testCaseId} on the environment's URL from version 1`, started.data.data.record);
    check((await b.client.claim(0)) === null, "runner B's claim gets nothing: the recording is runner A's");

    // 3. Runner A records; a scripted tester acts; the "UI" presses Stop.
    const tester = async (page: Page) => {
      check((await page.inputValue('#email')) === EMAIL, 'steps 1–2 were replayed in the recorder page (the email is filled)');
      const toolbar = (action: string) => page.click(`#srckube-recorder [data-action=${action}]`);
      await page.fill('#password', PASSWORD);
      await page.selectOption('#remember', { label: '30 days' });
      await page.click('button[type=submit]');
      await page.waitForSelector('[data-testid=banner]');
      await toolbar('assert');
      await page.click('[data-testid=banner]');
      await toolbar('contains');
    };
    const ui = (async () => {
      for (let i = 0; i < 300; i += 1) {
        const r = (await raw.get(`/api/v1/recordings/${jobId}`)).data.data;
        if ((r.recordedLines || []).filter((l: string) => /^\d+\./.test(l)).length >= 4) {
          for (const l of r.recordedLines) console.log(`  live | ${l}`);
          const stop = await raw.post(`/api/v1/recordings/${jobId}/stop`, {});
          check(stop.status === 200, 'the UI pressed Stop and review');
          return;
        }
        await sleep(200);
      }
      check(false, 'the live lines arrived');
    })();
    const controller = new AbortController();
    const complete = a.client.complete.bind(a.client);
    a.client.complete = async (id: string, c: Completion) => {
      await complete(id, c);
      controller.abort();
    };
    const exit = await runAgent({
      client: a.client,
      engineFactory: () => new PlaywrightEngine(),
      secrets: envSecrets({}),
      outputDir,
      headed: false,
      once: false,
      signal: controller.signal,
      claimWaitMs: 2000,
      log: () => undefined,
      runRecord: (job) =>
        runRecordJob(job, {
          client: a.client,
          createSession: (opts) => {
            const session = new RecordingSession({ ...opts, headless: true });
            const start = session.start.bind(session);
            session.start = async () => {
              const page = await start();
              void tester(page).catch((err) => check(false, 'the scripted tester finished', String(err)));
              return page;
            };
            return session;
          },
          replay: (page, spec, context, elements) => replayInPage(page, spec, context, elements, outputDir),
          secrets: envSecrets({}),
          log: () => undefined
        })
    });
    await ui;
    check(exit === 0, 'the agent exited cleanly');

    // 4. The recording.
    const done = (await raw.get(`/api/v1/recordings/${jobId}`)).data.data;
    check(done.status === 'passed', `${jobId} finished: ${done.status}`, done.error);
    const expected = [
      ...v1Steps,
      { fill: { element: 'Login.Password', value: '${secret.loginPassword}' } },
      { select: { element: 'Login.RememberMeFor', option: '30 days' } },
      { click: { element: 'Login.SignIn' } },
      { expect: { element: 'Home.Banner', contains: `Welcome, ${EMAIL}` } }
    ];
    const steps = done.recording ? done.recording.spec.steps : [];
    check(JSON.stringify(steps) === JSON.stringify(expected), 'the recording keeps steps 1–2 and adds the recorded ones after them', steps);
    const newNames = (done.recording ? done.recording.newElements : []).map((e: { page: string; name: string }) => `${e.page}.${e.name}`).sort();
    check(JSON.stringify(newNames) === JSON.stringify(['Home.Banner', 'Login.Password', 'Login.RememberMeFor', 'Login.SignIn']), 'four new elements; Login.Email reused', newNames);
    check(!JSON.stringify(done).includes(PASSWORD), 'the recording job holds no password');

    // 5. Save as the review does, then run version 2.
    for (const e of done.recording.newElements) {
      const created = await raw.post('/api/v1/objectrepo/elements', { application, page: e.page, name: e.name, locators: e.locators });
      if (created.status === 201) cleanups.push(() => raw.delete(`/api/v1/objectrepo/elements/${created.data.data.elementId}`));
      else check(false, `creating ${e.page}.${e.name}`, created.status);
    }
    const v2 = await raw.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec: done.recording.spec, baseVersion: done.record.baseVersion });
    check(v2.status === 201 && v2.data.data.version === 2 && v2.data.warnings.length === 0, `saved ${testCaseId} version 2 with no warnings`, v2.data);
    const run = await raw.post('/api/v1/jobs', { testCaseId, environmentId, data: [{ name: 'email', value: EMAIL }] });
    if (run.status !== 201) throw new Error(`Queueing version 2 answered ${run.status}: ${JSON.stringify(run.data)}`);
    const runController = new AbortController();
    const runComplete = b.client.complete.bind(b.client);
    b.client.complete = async (id: string, c: Completion) => {
      await runComplete(id, c);
      runController.abort();
    };
    await runAgent({ client: b.client, engineFactory: () => new PlaywrightEngine(), secrets: envSecrets({}), outputDir, headed: false, once: false, signal: runController.signal, claimWaitMs: 2000, log: () => undefined });
    const ran = (await raw.get(`/api/v1/jobs/${run.data.data.jobId}`)).data.data;
    for (const s of ran.steps) console.log(`  run | ${s.status === 'passed' ? '✓' : '✗'} ${s.summary}`);
    check(ran.status === 'passed' && ran.automationVersion === 2 && ran.steps.length === 6, `${ran.jobId} ran version 2: ${ran.status}`, ran.error);
    const { runs: made } = await automationRuns(raw, [ran.jobId]);
    for (const r of made) cleanups.push(() => raw.delete(`/api/v1/testexecution/${r._id}`));
    await sleep(1000);
    const recordedRuns = ((await raw.get('/api/v1/testexecution', { params: { automationJobId: jobId } })).data.data || []) as Array<{ _id: string }>;
    for (const r of recordedRuns) cleanups.push(() => raw.delete(`/api/v1/testexecution/${r._id}`));
    check(recordedRuns.length === 0 && !done.resultState, 'the recording made no test run');
  } finally {
    for (const undo of cleanups.reverse()) await undo().catch(() => undefined);
    await app.close();
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
  console.log(failures === 0 ? 'record-from-case: all checks passed' : `record-from-case: ${failures} check(s) failed`);
  return failures === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
