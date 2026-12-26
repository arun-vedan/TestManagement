import fs from 'fs';
import os from 'os';
import path from 'path';
import { PlaywrightEngine } from '@srckube/automation-engine';
import { runAgent, AgentOptions } from '../src/agent';
import { OrchestratorClient } from '../src/client';
import { envSecrets } from '../src/secrets';
import { FakeOrchestrator } from './fakeOrchestrator';
import { startLoginApp, LoginApp } from '../../engine/fixtures/login-app/server';

jest.setTimeout(60_000);

const TOKEN = 'srk_rnr_' + 'b'.repeat(43);
const PASSWORD = 'pw-123-secret';

let app: LoginApp;
let orch: FakeOrchestrator;
let outputDir: string;
let lines: string[];

const elements = {
  'Login.Email': [{ strategy: 'label', value: 'Email' }],
  'Login.Password': [{ strategy: 'label', value: 'Password' }],
  'Login.SignIn': [{ strategy: 'role', value: 'button', name: 'Sign in' }],
  'Home.Banner': [{ strategy: 'testId', value: 'banner' }]
};

const job = (jobId: string, overrides: Record<string, unknown> = {}) => ({
  jobId,
  spec: {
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
  },
  elements,
  env: { baseUrl: app.url },
  data: { email: 'ann@example.com' },
  browser: 'chromium',
  ...overrides
});

const options = (overrides: Partial<AgentOptions> = {}): AgentOptions => ({
  client: new OrchestratorClient(orch.url, TOKEN),
  engineFactory: () => new PlaywrightEngine(),
  secrets: envSecrets({ SRCKUBE_SECRET_LOGINPASSWORD: PASSWORD }),
  outputDir,
  headed: false,
  once: true,
  log: (line) => void lines.push(line),
  backoffMs: [10],
  claimWaitMs: 50,
  ...overrides
});

beforeAll(async () => {
  app = await startLoginApp({ email: 'ann@example.com', password: PASSWORD });
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  orch = new FakeOrchestrator();
  await orch.start();
  outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-agent-'));
  lines = [];
});
afterEach(async () => {
  await orch.stop();
  fs.rmSync(outputDir, { recursive: true, force: true });
});

describe('environment secrets (AM-16)', () => {
  const fetches = () => orch.calls.filter((c) => c.path.endsWith('/secrets'));

  test('a secret the environment holds is fetched for the job and used, with no local value', async () => {
    orch.jobs.push(job('JOB-1', { secretNames: ['loginPassword'] }));
    orch.jobSecrets['JOB-1'] = [{ name: 'loginPassword', value: PASSWORD }];
    expect(await runAgent(options({ secrets: envSecrets({}) }))).toBe(0);
    expect(orch.completed['JOB-1'].status).toBe('passed');
    expect(fetches()).toHaveLength(1);
    expect(orch.steps('JOB-1')[2].summary).toBe('Fill Login.Password with ••••');
    expect(JSON.stringify(orch.calls)).not.toContain(PASSWORD);
    expect(lines.join('\n')).not.toContain(PASSWORD);
  });

  test('the environment’s value wins over a local one', async () => {
    orch.jobs.push(job('JOB-1', { secretNames: ['loginPassword'] }));
    orch.jobSecrets['JOB-1'] = [{ name: 'loginPassword', value: PASSWORD }];
    await runAgent(options({ secrets: envSecrets({ SRCKUBE_SECRET_LOGINPASSWORD: 'wrong-local' }) }));
    expect(orch.completed['JOB-1'].status).toBe('passed');
  });

  test('nothing is fetched when the job names no secrets', async () => {
    orch.jobs.push(job('JOB-1'));
    await runAgent(options());
    expect(fetches()).toHaveLength(0);
  });

  test('a failed fetch completes the job as error, before any step and without a local fallback', async () => {
    orch.jobs.push(job('JOB-1', { secretNames: ['loginPassword'] }));
    orch.secretsFailure = true;
    await runAgent(options());
    expect(orch.completed['JOB-1']).toMatchObject({ status: 'error', error: { kind: 'error', message: "Could not fetch the environment's secrets" } });
    expect(orch.steps('JOB-1')).toHaveLength(0);
  });
});

describe('runAgent', () => {
  test('runs a claimed job, reports 5 steps, then completes passed', async () => {
    orch.jobs.push(job('JOB-1'));
    expect(await runAgent(options())).toBe(0);
    const steps = orch.steps('JOB-1');
    expect(steps.map((s) => [s.index, s.keyword, s.status])).toEqual([
      [0, 'open', 'passed'],
      [1, 'fill', 'passed'],
      [2, 'fill', 'passed'],
      [3, 'click', 'passed'],
      [4, 'expect', 'passed']
    ]);
    expect(steps[2].summary).toBe('Fill Login.Password with ••••');
    expect(orch.completed['JOB-1']).toEqual({ status: 'passed', evidence: [] });
    expect(orch.calls[0].path).toBe('/api/v1/agent/heartbeat');
    expect(orch.calls.every((c) => c.token === TOKEN)).toBe(true);
  });

  test('the secret never leaves the machine, in reports or log lines', async () => {
    orch.jobs.push(job('JOB-1'));
    await runAgent(options());
    expect(JSON.stringify(orch.calls)).not.toContain(PASSWORD);
    expect(lines.join('\n')).not.toContain(PASSWORD);
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  test('a failing job completes failed, with screenshot metadata', async () => {
    const failing = job('JOB-2');
    (failing.spec.steps[4] as any).expect.contains = 'Goodbye';
    orch.jobs.push({ ...failing, spec: failing.spec });
    await runAgent(options());
    const done = orch.completed['JOB-2'];
    expect(done.status).toBe('failed');
    expect(done.evidence).toEqual([{ kind: 'screenshot', name: 'failure-1.png', contentType: 'image/png', bytes: expect.any(Number) }]);
    expect(done.evidence[0].bytes).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(outputDir, 'JOB-2', 'failure-1.png'))).toBe(true);
  });

  test('cancel in the reply to step 2 completes the job cancelled after 2 steps', async () => {
    orch.cancelAfterStep = 1;
    orch.jobs.push(job('JOB-3'));
    await runAgent(options());
    expect(orch.steps('JOB-3')).toHaveLength(2);
    expect(orch.completed['JOB-3'].status).toBe('cancelled');
  });

  test('a missing secret fails that step as unresolved, naming the reference', async () => {
    orch.jobs.push(job('JOB-4'));
    await runAgent(options({ secrets: envSecrets({}) }));
    const steps = orch.steps('JOB-4');
    expect(steps[2]).toMatchObject({ status: 'failed', error: { kind: 'unresolved', message: expect.stringContaining('secret.loginPassword') } });
    expect(orch.completed['JOB-4'].status).toBe('failed');
  });

  test('a spec the engine cannot run completes as error, before any step', async () => {
    orch.jobs.push(job('JOB-5', { spec: { spec: 'srckube/v1', testCase: 'TC-1', application: 'x', steps: [{ apiRequest: { method: 'GET', url: 'http://x' } }] } }));
    await runAgent(options());
    expect(orch.steps('JOB-5')).toEqual([]);
    expect(orch.completed['JOB-5']).toMatchObject({ status: 'error', error: { kind: 'unsupported' } });
  });

  test('a rejected token exits 2 with a sentence', async () => {
    orch.rejectToken = true;
    expect(await runAgent(options())).toBe(2);
    expect(lines.join('\n')).toContain("This runner's token was rejected (deregistered?)");
  });

  test('a failed claim is retried after backoff', async () => {
    orch.claimFailures = 1;
    orch.jobs.push(job('JOB-6'));
    expect(await runAgent(options())).toBe(0);
    expect(orch.completed['JOB-6'].status).toBe('passed');
    expect(orch.calls.filter((c) => c.path === '/api/v1/agent/jobs/claim')).toHaveLength(2);
  });

  test('stopping the agent mid-job completes it as error "The agent was stopped"', async () => {
    const controller = new AbortController();
    orch.jobs.push(job('JOB-7'));
    const origSteps = orch.steps.bind(orch);
    const running = runAgent(options({ signal: controller.signal, once: false }));
    // Abort once the first step has been reported.
    while (origSteps('JOB-7').length === 0) await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    expect(await running).toBe(0);
    expect(orch.completed['JOB-7']).toEqual({ status: 'error', error: { kind: 'error', message: 'The agent was stopped' }, evidence: [] });
  });

  test('stopping during the last step still reports the run that finished', async () => {
    const controller = new AbortController();
    orch.onStep = (body) => {
      if (body.index === 4) controller.abort();
    };
    orch.jobs.push(job('JOB-8'));
    expect(await runAgent(options({ signal: controller.signal, once: false }))).toBe(0);
    expect(orch.completed['JOB-8']).toEqual({ status: 'passed', evidence: [] });
  });

  test('stopping while idle exits 0 without completing anything', async () => {
    const controller = new AbortController();
    const running = runAgent(options({ signal: controller.signal, once: false }));
    await new Promise((r) => setTimeout(r, 100));
    controller.abort();
    expect(await running).toBe(0);
    expect(orch.completed).toEqual({});
  });
});

describe('record jobs (RC-01)', () => {
  test('a record job goes to the recorder, not the test runner', async () => {
    const recorded: string[] = [];
    orch.jobs.push({ ...job('JOB-9'), kind: 'record', testCaseId: 'TC-1', record: { application: 'login-fixture', url: app.url, insertAfter: 0, baseVersion: 0 } });
    expect(await runAgent(options({ runRecord: async (j) => void recorded.push(j.jobId) }))).toBe(0);
    expect(recorded).toEqual(['JOB-9']);
    expect(orch.steps('JOB-9')).toEqual([]);
  });

  test('a job with no kind (an older server) is still run as a test', async () => {
    const recorded: string[] = [];
    orch.jobs.push(job('JOB-10'));
    await runAgent(options({ runRecord: async (j) => void recorded.push(j.jobId) }));
    expect(recorded).toEqual([]);
    expect(orch.completed['JOB-10'].status).toBe('passed');
  });

  test('the agent tells the server it can record (review I1)', async () => {
    orch.jobs.push(job('JOB-11'));
    await runAgent(options());
    const claimCall = orch.calls.find((c) => c.path === '/api/v1/agent/jobs/claim');
    expect(claimCall!.body.kinds).toEqual(['run', 'record']);
  });

  test("a job's headed, viewport and locale shape the browser session (PB-04)", async () => {
    const sessions: any[] = [];
    const engineFactory = () => {
      const real = new PlaywrightEngine();
      const start = real.start.bind(real);
      real.start = async (session) => {
        sessions.push(session);
        return start({ ...session, headless: true });
      };
      return real;
    };
    orch.jobs.push({ ...job('JOB-12'), headed: true, viewport: { width: 1024, height: 700 }, locale: 'de-DE' });
    await runAgent(options({ engineFactory }));
    expect(sessions[0]).toMatchObject({ headless: false, viewport: { width: 1024, height: 700 }, locale: 'de-DE' });
    orch.jobs.push(job('JOB-13'));
    await runAgent(options({ engineFactory, headed: true }));
    expect(sessions[1]).toMatchObject({ headless: false });
    expect(sessions[1].viewport).toBeUndefined();
  });
});

