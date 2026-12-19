// End-to-end proof for EX-05 through the real stack: Kong, Keycloak, the
// orchestrator and this agent.
//
//   1. Registers a runner in the Default Project (id 1) with a service token.
//   2. Starts the login fixture on this machine.
//   3. Queues N jobs (default 20) of the login test through /api/v1/jobs.
//   4. Runs the agent in-process until every job has completed.
//   5. Reads each job back through the user API and prints it.
//   6. With --cancel-one, queues one more job and cancels it mid-run.
//   7. Deregisters the runner. Exits 1 unless every job passed (and the
//      cancelled one ended cancelled with partial steps).
//
// With --stored (AD-11), the login test is stored first instead of being sent
// whole: a test case in testRepoService, the four elements in objectRepo and
// the spec as version 1 in automationService. Jobs are then queued by
// testCaseId, and each must record automationVersion 1. Everything it
// created is removed at the end.
//
// Needs TEST_KEYCLOAK_CLIENT_SECRET (as the live suites do) and the stack on
// TEST_BASE_URL (default http://localhost:8000). The login password is a
// secret: it reaches the agent only as SRCKUBE_SECRET_LOGINPASSWORD.

import axios from 'axios';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PlaywrightEngine } from '@srckube/automation-engine';
import { runAgent } from '../src/agent';
import { OrchestratorClient, Completion } from '../src/client';
import { envSecrets } from '../src/secrets';
import { startLoginApp } from '../../engine/fixtures/login-app/server';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getServiceToken } = require('../../../backend/shared/test-utils/getServiceToken');

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const PROJECT = '1';
const args = process.argv.slice(2);
const runs = Number(args[args.indexOf('--runs') + 1]) || 20;
const cancelOne = args.includes('--cancel-one');
const stored = args.includes('--stored');

let spec = {
  spec: 'srckube/v1',
  testCase: 'TC-1',
  application: 'login-fixture',
  steps: [
    { open: { url: '${env.baseUrl}/login' } },
    { fill: { element: 'Login.Email', value: '${data.email}' } },
    { fill: { element: 'Login.Password', value: '${secret.loginPassword}' } },
    { click: { element: 'Login.SignIn' } },
    { expect: { element: 'Home.Banner', contains: 'Welcome' } }
  ]
};
const elements = [
  { name: 'Login.Email', locators: [{ strategy: 'label', value: 'Email' }] },
  { name: 'Login.Password', locators: [{ strategy: 'label', value: 'Password' }] },
  { name: 'Login.SignIn', locators: [{ strategy: 'role', value: 'button', name: 'Sign in' }] },
  { name: 'Home.Banner', locators: [{ strategy: 'testId', value: 'banner' }] }
];

async function main(): Promise<number> {
  const password = process.env.SRCKUBE_SECRET_LOGINPASSWORD || `pw-${crypto.randomBytes(6).toString('hex')}`;
  // Service tokens live a few minutes; a long run outlives one, so every
  // request gets a fresh one.
  const api = axios.create({ baseURL: BASE_URL, headers: { 'X-Project-Id': PROJECT }, validateStatus: () => true });
  api.interceptors.request.use(async (config) => {
    config.headers.Authorization = `Bearer ${await getServiceToken()}`;
    return config;
  });

  // Earlier runs may have left queued jobs; this run's agent must get only its own.
  const leftover = await api.get('/api/v1/jobs?status=queued');
  for (const j of leftover.data.data || []) await api.post(`/api/v1/jobs/${j.jobId}/cancel`, {});

  const reg = await api.post('/api/v1/runners', { name: `e2e-agent-${Date.now()}`, kind: 'local', capabilities: ['engine:playwright', 'browser:chromium'] });
  if (reg.status !== 201) throw new Error(`Runner registration answered ${reg.status}: ${JSON.stringify(reg.data)}`);
  const runner = reg.data.data;
  const runnerToken: string = reg.data.registrationToken;
  const app = await startLoginApp({ email: 'ann@example.com', password });
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-e2e-'));
  let failures = 0;
  const cleanups: Array<() => Promise<unknown>> = [];

  try {
    let testCaseId: string | undefined;
    if (stored) {
      const tc = await api.post('/api/v1/testrepo', { TestCaseSummary: 'e2e stored login test', TestCaseDescription: 'Created and removed by queue-replay --stored' });
      if (tc.status !== 201) throw new Error(`Creating the test case answered ${tc.status}: ${JSON.stringify(tc.data)}`);
      testCaseId = tc.data.data.TestCaseId as string;
      const tcMongoId = tc.data.data._id;
      cleanups.push(() => api.delete(`/api/v1/testrepo/${tcMongoId}`));
      const application = `login-fixture-${Date.now()}`;
      for (const e of elements) {
        const [page, name] = e.name.split('.');
        const resp = await api.post('/api/v1/objectrepo/elements', { application, page, name, locators: e.locators });
        if (resp.status !== 201) throw new Error(`Creating ${e.name} answered ${resp.status}: ${JSON.stringify(resp.data)}`);
        const elementId = resp.data.data.elementId;
        cleanups.push(() => api.delete(`/api/v1/objectrepo/elements/${elementId}`));
      }
      spec = { ...spec, testCase: testCaseId, application };
      const saved = await api.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec, baseVersion: 0 });
      if (saved.status !== 201) throw new Error(`Saving the test answered ${saved.status}: ${JSON.stringify(saved.data)}`);
      if (saved.data.warnings.length > 0) throw new Error(`Saving the test warned: ${saved.data.warnings.join('; ')}`);
      console.log(`Stored ${testCaseId} version ${saved.data.data.version} (${application}, ${elements.length} elements)`);
    }

    const queue = async () => {
      const values = { env: [{ name: 'baseUrl', value: app.url }], data: [{ name: 'email', value: 'ann@example.com' }] };
      const resp = await api.post('/api/v1/jobs', stored ? { testCaseId, ...values } : { spec, elements, ...values });
      if (resp.status !== 201) throw new Error(`Queueing answered ${resp.status}: ${JSON.stringify(resp.data)}`);
      return resp.data.data.jobId as string;
    };
    const jobIds: string[] = [];
    for (let i = 0; i < runs; i += 1) jobIds.push(await queue());
    console.log(`Queued ${runs} jobs (${jobIds[0]}..${jobIds[jobIds.length - 1]}) for ${runner.runnerId}`);

    const client = new OrchestratorClient(BASE_URL, runnerToken);
    const controller = new AbortController();
    let completed = 0;
    // The agent stops once every job is done, the cancelled one included.
    const expected = runs + (cancelOne ? 1 : 0);
    const complete = client.complete.bind(client);
    client.complete = async (jobId: string, c: Completion) => {
      await complete(jobId, c);
      completed += 1;
      if (completed >= expected) controller.abort();
    };
    const log: string[] = [];
    const agent = runAgent({
      client,
      engineFactory: () => new PlaywrightEngine(),
      secrets: envSecrets({ SRCKUBE_SECRET_LOGINPASSWORD: password }),
      outputDir,
      headed: false,
      once: false,
      signal: controller.signal,
      claimWaitMs: 2000,
      log: (line) => void log.push(line)
    });

    let cancelledId: string | undefined;
    if (cancelOne) {
      // Wait for the N jobs, then queue one more and cancel it after its first step.
      while (completed < runs) await new Promise((r) => setTimeout(r, 100));
      cancelledId = await queue();
      for (;;) {
        const resp = await api.get(`/api/v1/jobs/${cancelledId}`);
        if (resp.status !== 200) throw new Error(`Reading ${cancelledId} answered ${resp.status}: ${JSON.stringify(resp.data)}`);
        if (resp.data.data.steps.length >= 1) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      const c = await api.post(`/api/v1/jobs/${cancelledId}/cancel`, {});
      console.log(`Cancel requested for ${cancelledId}: ${c.status}`);
    }

    const exit = await agent;
    if (exit !== 0) throw new Error(`The agent exited ${exit}`);

    const durations: number[] = [];
    for (const [i, jobId] of jobIds.entries()) {
      const j = (await api.get(`/api/v1/jobs/${jobId}`)).data.data;
      const ms = new Date(j.finishedAt).getTime() - new Date(j.startedAt).getTime();
      durations.push(ms);
      const marks = j.steps.map((s: any) => `${s.status === 'passed' ? '✓' : '✗'}${s.durationMs}`).join(' ');
      console.log(`job ${String(i + 1).padStart(2)}/${runs}  ${jobId.padEnd(8)} ${j.status.padEnd(7)} ${String(ms).padStart(5)} ms  ${j.runnerId}  [${marks}]`);
      if (j.status !== 'passed' || j.steps.length !== 5) failures += 1;
      if (stored && (j.testCaseId !== testCaseId || j.automationVersion !== 1)) {
        console.log(`  ✗ ${jobId} records ${j.testCaseId} v${j.automationVersion}, not ${testCaseId} v1`);
        failures += 1;
      }
      if (JSON.stringify(j).includes(password)) {
        console.log(`  ✗ ${jobId} contains the secret`);
        failures += 1;
      }
    }
    const sorted = [...durations].sort((a, b) => a - b);
    if (stored) console.log(`every job ran ${testCaseId} automation version 1`);
    console.log(`${runs - failures}/${runs} passed · median ${sorted[Math.floor(sorted.length / 2)]} ms · min ${sorted[0]} ms · max ${sorted[sorted.length - 1]} ms (claim to complete, server clock)`);

    if (cancelledId) {
      const j = (await api.get(`/api/v1/jobs/${cancelledId}`)).data.data;
      const ok = j.status === 'cancelled' && j.steps.length >= 1 && j.steps.length < 5;
      console.log(`cancel check: ${cancelledId} ${j.status} after ${j.steps.length} of 5 steps ${ok ? '✓' : '✗'}`);
      if (!ok) failures += 1;
    }
    if (log.join('\n').includes(password) || log.join('\n').includes(runnerToken)) {
      console.log('✗ the agent log contains a secret or the token');
      failures += 1;
    }
  } finally {
    for (const undo of cleanups.reverse()) await undo();
    await app.close();
    await api.delete(`/api/v1/runners/${runner.runnerId}`);
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
  return failures === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
