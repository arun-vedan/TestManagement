import { runSpec, RunOptions, StepRecord } from '../src/interpreter';
import { staticElements } from '../src/elements';
import { FakeEngine } from './fakeEngine';

const loginSpec = {
  spec: 'srckube/v1',
  testCase: 'TC-1',
  application: 'login-fixture',
  steps: [
    { open: { url: '${env.baseUrl}/login' } },
    { fill: { element: 'Login.Email', value: '${data.email}' } },
    { fill: { element: 'Login.Password', value: '${secret.password}' } },
    { click: { element: 'Login.SignIn' } },
    { expect: { element: 'Home.Banner', contains: 'Welcome' } }
  ]
};

const elements = staticElements({
  'Login.Email': [{ strategy: 'label', value: 'Email' }],
  'Login.Password': [{ strategy: 'label', value: 'Password' }],
  'Login.SignIn': [{ strategy: 'role', value: 'button', name: 'Sign in' }],
  'Home.Banner': [{ strategy: 'testId', value: 'banner' }]
});

const options = (engine: FakeEngine): RunOptions => ({
  engine,
  elements,
  context: {
    env: { baseUrl: 'http://localhost:4100' },
    data: { email: 'ann@example.com' },
    vars: {},
    secrets: (name) => (name === 'password' ? 'hunter2-secret' : undefined)
  },
  session: { browser: 'chromium', headless: true, outputDir: '/tmp/out' }
});

describe('runSpec', () => {
  test('runs steps in order and passes', async () => {
    const engine = new FakeEngine();
    const result = await runSpec(loginSpec, options(engine));
    expect(result.status).toBe('passed');
    expect(engine.calls).toEqual(['start', 'run:open', 'run:fill', 'run:fill', 'run:click', 'run:expect', 'stop']);
    expect(engine.steps[0]).toEqual({ keyword: 'open', url: 'http://localhost:4100/login' });
    expect(engine.steps[2]).toEqual({
      keyword: 'fill',
      element: { name: 'Login.Password', locators: [{ strategy: 'label', value: 'Password' }] },
      value: 'hunter2-secret',
      sensitive: true
    });
    expect(result.steps.map((s) => s.summary)).toEqual([
      'Open http://localhost:4100/login',
      'Fill Login.Email with "ann@example.com"',
      'Fill Login.Password with ••••',
      'Click Login.SignIn',
      'Expect Home.Banner to contain "Welcome"'
    ]);
  });

  test('select and press resolve references and read as sentences (RC-02)', async () => {
    const engine = new FakeEngine();
    const spec = {
      ...loginSpec,
      steps: [
        { select: { element: 'Login.Email', option: '${data.plan}' } },
        { press: { element: 'Login.Email', key: 'Enter' } }
      ]
    };
    const opts = options(engine);
    const result = await runSpec(spec, { ...opts, context: { ...opts.context, data: { plan: '30 days' } } });
    expect(result.status).toBe('passed');
    expect(engine.steps[0]).toEqual({ keyword: 'select', element: { name: 'Login.Email', locators: [{ strategy: 'label', value: 'Email' }] }, option: '30 days' });
    expect(engine.steps[1]).toMatchObject({ keyword: 'press', key: 'Enter' });
    expect(result.steps.map((s) => s.summary)).toEqual(['Select "30 days" in Login.Email', 'Press Enter in Login.Email']);
  });

  test('stops at first failure and collects evidence', async () => {
    const engine = new FakeEngine({ 3: { status: 'failed', durationMs: 5, error: { kind: 'element-not-found', message: 'Could not find Login.SignIn within 10 s' } } });
    const result = await runSpec(loginSpec, options(engine));
    expect(result.status).toBe('failed');
    expect(result.steps).toHaveLength(4);
    expect(result.steps[3].result.error).toEqual({ kind: 'element-not-found', message: 'Could not find Login.SignIn within 10 s' });
    expect(engine.calls.slice(-2)).toEqual(['evidence:true', 'stop']);
    expect(result.evidence).toEqual([{ kind: 'screenshot', path: '/tmp/failure-1.png', contentType: 'image/png' }]);
  });

  test('unsupported keyword fails before start', async () => {
    const engine = new FakeEngine();
    const spec = { ...loginSpec, steps: [...loginSpec.steps, { apiRequest: { method: 'GET', url: 'http://x' } }] };
    const result = await runSpec(spec, options(engine));
    expect(result.status).toBe('failed');
    expect(engine.calls).toEqual([]);
    expect(result.error).toEqual({ kind: 'unsupported', message: expect.stringContaining('apiRequest') });
    expect(result.error!.message).toContain('step 6');
  });

  test('unknown element fails as unresolved', async () => {
    const engine = new FakeEngine();
    const spec = { ...loginSpec, steps: [{ click: { element: 'Login.Nope' } }] };
    const result = await runSpec(spec, options(engine));
    expect(result.status).toBe('failed');
    expect(result.steps[0].result.error).toEqual({ kind: 'unresolved', message: expect.stringContaining('Login.Nope') });
    expect(engine.calls).toEqual(['start', 'evidence:true', 'stop']);
  });

  test('unknown reference fails as unresolved', async () => {
    const engine = new FakeEngine();
    const spec = { ...loginSpec, steps: [{ open: { url: '${env.missing}/x' } }] };
    const result = await runSpec(spec, options(engine));
    expect(result.steps[0].result.error).toEqual({ kind: 'unresolved', message: expect.stringContaining('env.missing') });
  });

  test('masks secrets in errors', async () => {
    const engine = new FakeEngine({ 2: { status: 'failed', durationMs: 5, error: { kind: 'timeout', message: 'fill("hunter2-secret") timed out' } } });
    const result = await runSpec(loginSpec, options(engine));
    const text = JSON.stringify(result);
    expect(text).not.toContain('hunter2-secret');
    expect(result.steps[2].result.error!.message).toBe('fill("••••") timed out');
  });

  test('masks the raw secret when it is only part of a value', async () => {
    const engine = new FakeEngine({ 2: { status: 'failed', durationMs: 5, error: { kind: 'assertion', message: 'page said hunter2-secret is wrong' } } });
    const spec = {
      ...loginSpec,
      steps: [
        loginSpec.steps[0],
        loginSpec.steps[1],
        { fill: { element: 'Login.Password', value: 'Bearer ${secret.password}' } },
        loginSpec.steps[3]
      ]
    };
    const result = await runSpec(spec, options(engine));
    expect(JSON.stringify(result)).not.toContain('hunter2-secret');
    expect(result.steps[2].result.error!.message).toBe('page said •••• is wrong');
  });

  test('masks each secret in a value built from two secrets', async () => {
    const engine = new FakeEngine({ 2: { status: 'failed', durationMs: 5, error: { kind: 'assertion', message: 'rejected token-one and token-two' } } });
    const opts = options(engine);
    opts.context.secrets = (name) => ({ a: 'token-one', b: 'token-two' })[name];
    const spec = { ...loginSpec, steps: [loginSpec.steps[0], loginSpec.steps[1], { fill: { element: 'Login.Password', value: '${secret.a}${secret.b}' } }] };
    const result = await runSpec(spec, opts);
    expect(result.steps[2].result.error!.message).toBe('rejected •••• and ••••');
  });

  test('a thrown engine error becomes a failed step and stop is still called', async () => {
    const engine = new FakeEngine({ 2: new Error('browser crashed while typing hunter2-secret') });
    const result = await runSpec(loginSpec, options(engine));
    expect(result.status).toBe('failed');
    expect(result.steps[2].result.error).toEqual({ kind: 'error', message: 'browser crashed while typing ••••' });
    expect(engine.calls[engine.calls.length - 1]).toBe('stop');
  });

  test('onStep receives each masked record in order', async () => {
    const seen: StepRecord[] = [];
    const engine = new FakeEngine();
    const result = await runSpec(loginSpec, { ...options(engine), onStep: (r) => void seen.push(r) });
    expect(result.status).toBe('passed');
    expect(seen.map((r) => r.index)).toEqual([0, 1, 2, 3, 4]);
    expect(seen[2].summary).toBe('Fill Login.Password with ••••');
  });

  test('onStep cancel stops after the current step', async () => {
    const engine = new FakeEngine();
    const result = await runSpec(loginSpec, { ...options(engine), onStep: (r) => (r.index === 1 ? { cancel: true } : undefined) });
    expect(result.status).toBe('cancelled');
    expect(result.steps).toHaveLength(2);
    expect(engine.calls.slice(-2)).toEqual(['run:fill', 'stop']);
    expect(result.evidence).toEqual([]);
  });

  test('cancel on the last step still passes', async () => {
    const engine = new FakeEngine();
    const result = await runSpec(loginSpec, { ...options(engine), onStep: (r) => (r.index === 4 ? { cancel: true } : undefined) });
    expect(result.status).toBe('passed');
  });

  test('onStep throwing fails the run and still stops', async () => {
    const engine = new FakeEngine();
    const result = await runSpec(loginSpec, {
      ...options(engine),
      onStep: async (r) => {
        if (r.index === 1) throw new Error('server said 503 for hunter2-secret');
      }
    });
    expect(result.status).toBe('failed');
    expect(result.error).toEqual({ kind: 'error', message: expect.stringContaining('could not report step 2') });
    expect(engine.calls[engine.calls.length - 1]).toBe('stop');
  });

  test('invalid spec rejected without starting', async () => {
    const engine = new FakeEngine();
    const result = await runSpec({ ...loginSpec, steps: [{ clik: { element: 'A.B' } }] }, options(engine));
    expect(result.status).toBe('failed');
    expect(result.errors).toEqual([expect.objectContaining({ path: 'steps[0]' })]);
    expect(engine.calls).toEqual([]);
  });
});
