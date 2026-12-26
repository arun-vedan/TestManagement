// RC-01 / RC-05: a record job from the orchestrator. The session, the replay
// and the client are stand-ins; session.test.ts covers the real recorder.
import { runRecordJob, RecordJobDeps } from '../../src/record/job';
import type { ClaimedJob } from '../../src/client';

const steps = [
  { open: { url: '${env.baseUrl}/login' } },
  { fill: { element: 'Login.Email', value: '${data.email}' } },
  { click: { element: 'Login.SignIn' } },
  { expect: { element: 'Home.Banner', visible: true } }
];

const job = (insertAfter: number, extra: Partial<ClaimedJob> = {}): ClaimedJob => ({
  jobId: 'JOB-7',
  kind: 'record',
  testCaseId: 'TC-1',
  spec: { spec: 'srckube/v1', testCase: 'TC-1', application: 'shop', steps },
  elements: { 'Login.Email': [{ strategy: 'label', value: 'Email' }], 'Login.SignIn': [{ strategy: 'role', value: 'button', name: 'Sign in' }] },
  env: { baseUrl: 'https://shop.test' },
  data: { email: 'ann@example.com' },
  browser: 'chromium',
  secretNames: [],
  record: { application: 'shop', url: 'https://shop.test', insertAfter, baseVersion: 2 },
  ...extra
});

interface FakeSessionOpts {
  recorded?: any[];
  lines?: string[];
  newElements?: any[];
  samples?: any[];
}

function fakeDeps(o: FakeSessionOpts = {}, replies: Array<{ stop: boolean; cancel: boolean }> = []) {
  const progress: string[][] = [];
  const completions: any[] = [];
  const sessions: any[] = [];
  const replays: any[] = [];
  let replyIndex = 0;
  let finishSession: () => void = () => undefined;
  const deps: RecordJobDeps = {
    client: {
      async recordingProgress(jobId: string, lines: string[]) {
        progress.push(lines);
        const r = replies[Math.min(replyIndex, replies.length - 1)] ?? { stop: false, cancel: false };
        replyIndex += 1;
        return r;
      },
      async complete(jobId: string, completion: any) {
        completions.push(completion);
      },
      async jobSecrets() {
        return { loginPassword: 'pw' };
      }
    },
    createSession: (opts) => {
      const session = {
        opts,
        stopped: false,
        done: new Promise<void>((resolve) => (finishSession = resolve)),
        async start() {
          if (opts.replay) await opts.replay({} as any);
          for (const line of o.lines ?? ['1. Click Login.SignIn']) opts.onLine?.(line);
          return {} as any;
        },
        async stop() {
          session.stopped = true;
          finishSession();
        },
        result() {
          return { spec: { spec: 'srckube/v1' as const, testCase: 'TC-1', application: 'shop', steps: o.recorded ?? [{ click: { element: 'Cart.Checkout' } }] }, newElements: o.newElements ?? [], samples: o.samples ?? [], notes: [], fragile: [] };
        }
      };
      sessions.push(session);
      return session;
    },
    replay: async (page, spec, context) => {
      replays.push({ spec, context });
      return { ok: true };
    },
    secrets: () => undefined,
    log: () => undefined,
    flushMs: 5
  };
  return { deps, progress, completions, sessions, replays, finish: () => finishSession() };
}

const decode = (b64: string) => JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('runRecordJob', () => {
  test('a first recording (insertAfter 0) opens the base URL headed, replays nothing, and completes with the recorded steps', async () => {
    const f = fakeDeps({}, [{ stop: true, cancel: false }]);
    await runRecordJob(job(0, { spec: { spec: 'srckube/v1', testCase: 'TC-1', application: 'shop', steps: [] } }), f.deps);
    expect(f.sessions[0].opts).toMatchObject({ testCaseId: 'TC-1', application: 'shop', baseUrl: 'https://shop.test', headless: false });
    expect(f.sessions[0].opts.replay).toBeUndefined();
    expect(f.replays).toHaveLength(0);
    expect(f.completions[0].status).toBe('passed');
    expect(decode(f.completions[0].recordingBase64).spec.steps).toEqual([{ click: { element: 'Cart.Checkout' } }]);
  });

  test('resuming after step 2 replays steps 1–2 first, then puts the new steps between 2 and 3 (RC-05)', async () => {
    const f = fakeDeps({}, [{ stop: true, cancel: false }]);
    await runRecordJob(job(2), f.deps);
    expect(f.replays[0].spec.steps).toEqual(steps.slice(0, 2));
    expect(f.replays[0].context).toMatchObject({ env: { baseUrl: 'https://shop.test' }, data: { email: 'ann@example.com' } });
    const recording = decode(f.completions[0].recordingBase64);
    expect(recording.spec.steps).toEqual([steps[0], steps[1], { click: { element: 'Cart.Checkout' } }, steps[2], steps[3]]);
    expect(recording.spec.testCase).toBe('TC-1');
  });

  test('recording at the end keeps every old step first', async () => {
    const f = fakeDeps({}, [{ stop: true, cancel: false }]);
    await runRecordJob(job(4), f.deps);
    expect(decode(f.completions[0].recordingBase64).spec.steps).toEqual([...steps, { click: { element: 'Cart.Checkout' } }]);
  });

  test('a step that cannot be replayed ends the job as an error naming it', async () => {
    const f = fakeDeps();
    f.deps.replay = async () => ({ ok: false, message: 'Step 2 could not be replayed: Could not find Login.Email within 10 s' });
    await runRecordJob(job(2), f.deps);
    expect(f.completions[0]).toMatchObject({ status: 'error', error: { kind: 'error', message: 'Step 2 could not be replayed: Could not find Login.Email within 10 s' } });
    expect(f.sessions[0].stopped).toBe(true);
  });

  test('live lines are sent in batches, and a Discard (cancel) completes as cancelled with no recording', async () => {
    const f = fakeDeps({ lines: ['1. Click A', '2. Click B'] }, [{ stop: false, cancel: false }, { stop: false, cancel: true }]);
    await runRecordJob(job(0), f.deps);
    expect(f.progress.flat()).toEqual(['1. Click A', '2. Click B']);
    expect(f.completions[0]).toEqual({ status: 'cancelled', evidence: [] });
  });

  test('the person closing the browser ends the recording with what was recorded', async () => {
    const f = fakeDeps();
    const running = runRecordJob(job(0), f.deps);
    await tick();
    f.finish();
    await running;
    expect(f.completions[0].status).toBe('passed');
  });

  test('nothing recorded and nothing to keep is an error, not an empty version', async () => {
    const f = fakeDeps({ recorded: [] }, [{ stop: true, cancel: false }]);
    await runRecordJob(job(0, { spec: { spec: 'srckube/v1', testCase: 'TC-1', application: 'shop', steps: [] } }), f.deps);
    expect(f.completions[0]).toMatchObject({ status: 'error', error: { message: 'Nothing was recorded' } });
  });

  test('new elements and data samples travel with the recording; secret values never do', async () => {
    const f = fakeDeps(
      { recorded: [{ fill: { element: 'Login.Password', value: '${secret.loginPassword}' } }], newElements: [{ page: 'Login', name: 'Password', locators: [{ strategy: 'label', value: 'Password' }] }], samples: [{ column: 'email', value: 'ann@example.com' }] },
      [{ stop: true, cancel: false }]
    );
    await runRecordJob(job(0), f.deps);
    const body = Buffer.from(f.completions[0].recordingBase64, 'base64').toString('utf8');
    const recording = JSON.parse(body);
    expect(recording.newElements).toHaveLength(1);
    expect(recording.samples).toEqual([{ column: 'email', value: 'ann@example.com' }]);
    expect(body).not.toContain('"pw"');
  });

  test('the environment secrets the replayed steps need are fetched for the replay', async () => {
    const f = fakeDeps({}, [{ stop: true, cancel: false }]);
    await runRecordJob(job(2, { secretNames: ['loginPassword'] }), f.deps);
    expect(f.replays[0].context.secrets('loginPassword')).toBe('pw');
  });

  test('a recording nobody touches for the idle time ends with what was recorded, so the runner is freed (review I2)', async () => {
    const f = fakeDeps({ lines: [] });
    f.deps.idleMs = 40;
    await runRecordJob(job(0), f.deps);
    expect(f.sessions[0].stopped).toBe(true);
    expect(f.completions[0].status).toBe('passed');
  });

  test('a recording ends at the hard cap even while lines keep coming (review I2)', async () => {
    const f = fakeDeps({ lines: [] });
    f.deps.maxMs = 60;
    f.deps.idleMs = 10_000;
    const keepTyping = setInterval(() => f.sessions[0]?.opts.onLine?.('x. Click A'), 5);
    try {
      await runRecordJob(job(0), f.deps);
    } finally {
      clearInterval(keepTyping);
    }
    expect(f.completions[0].status).toBe('passed');
  });

  test('progress is sent while the replay runs, so Discard reaches a long replay (review #8)', async () => {
    const f = fakeDeps({}, [{ stop: false, cancel: true }]);
    let replaySawProgress = false;
    f.deps.replay = async () => {
      await tick(40);
      replaySawProgress = f.progress.length > 0;
      return { ok: true };
    };
    await runRecordJob(job(2), f.deps);
    expect(replaySawProgress).toBe(true);
    expect(f.completions[0].status).toBe('cancelled');
  });

  test('a record job without its record settings completes as an error instead of throwing (review #14)', async () => {
    const f = fakeDeps();
    await runRecordJob({ ...job(0), record: undefined }, f.deps);
    expect(f.completions[0]).toMatchObject({ status: 'error', error: { message: expect.stringMatching(/record settings/) } });
  });

  test('Discard during a replay that the closing browser breaks still ends as cancelled', async () => {
    const f = fakeDeps({}, [{ stop: false, cancel: true }]);
    f.deps.replay = async () => {
      await tick(40);
      return { ok: false, message: 'Target page, context or browser has been closed' };
    };
    await runRecordJob(job(2), f.deps);
    expect(f.completions[0]).toEqual({ status: 'cancelled', evidence: [] });
  });

  test('when the server expanded step groups for the replay, those steps are replayed; the merge keeps the stored ones (AD-05)', async () => {
    const f = fakeDeps({}, [{ stop: true, cancel: false }]);
    const grouped = [{ useGroup: { group: 'SS-4' } }, { click: { element: 'Login.SignIn' } }];
    const expanded = [{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: 'x' } }];
    await runRecordJob(job(1, { spec: { spec: 'srckube/v1', testCase: 'TC-1', application: 'shop', steps: grouped }, record: { application: 'shop', url: 'https://shop.test', insertAfter: 1, baseVersion: 2, replaySteps: expanded } }), f.deps);
    expect(f.replays[0].spec.steps).toEqual(expanded);
    expect(decode(f.completions[0].recordingBase64).spec.steps).toEqual([grouped[0], { click: { element: 'Cart.Checkout' } }, grouped[1]]);
  });
});

