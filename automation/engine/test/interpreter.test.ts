import { runSpec, RunOptions } from '../src/interpreter';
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
    const spec = { ...loginSpec, steps: [...loginSpec.steps, { 'api.request': { method: 'GET', url: 'http://x' } }] };
    const result = await runSpec(spec, options(engine));
    expect(result.status).toBe('failed');
    expect(engine.calls).toEqual([]);
    expect(result.error).toEqual({ kind: 'unsupported', message: expect.stringContaining('api.request') });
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

  test('a thrown engine error becomes a failed step and stop is still called', async () => {
    const engine = new FakeEngine({ 2: new Error('browser crashed while typing hunter2-secret') });
    const result = await runSpec(loginSpec, options(engine));
    expect(result.status).toBe('failed');
    expect(result.steps[2].result.error).toEqual({ kind: 'error', message: 'browser crashed while typing ••••' });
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
