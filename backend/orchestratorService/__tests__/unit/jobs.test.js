// Job routes (EX-05, EX-06), through Express with the real validator and the
// real service-core error handler. Stand-ins: auth middleware stubs that
// record their order, an in-memory store of real mongoose documents, and an
// audit recorder. The live suite (../jobs.api.test.js) covers the real stack.

const express = require('express');
const request = require('supertest');
const { errorHandler, roleCan } = require('@srckube/service-core');
const Job = require('../../models/job');
const EnvironmentSettings = require('../../models/environmentSettings');
const { createJobsRouter } = require('../../routes/jobs');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');
const { loginJob, loginElements, loginSpec } = require('../../testHelpers/fixtures');
const { DownstreamError } = require('../../lib/clients');

// AM-16: releaseService knows two environments in project 7.
const STAGING = '65a1b2c3d4e5f60718293a4b';
const PROD = '65a1b2c3d4e5f60718293a4c';
const NO_URL = '65a1b2c3d4e5f60718293a4e';
const ENVIRONMENTS = {
  [STAGING]: { id: STAGING, name: 'Staging', url: 'https://staging.example' },
  [PROD]: { id: PROD, name: 'Prod', url: 'https://prod.example' },
  [NO_URL]: { id: NO_URL, name: 'Bare', url: '' }
};

// Stand-ins for automationService and objectRepo: TC-1 has versions 1 and 2
// of the login test; the object repository holds the four login elements.
// RS-01: testPlanExecutionService holds Run-9, which has a row for TC-1;
// testRepoService knows TC-1's summary.
const RUN_ID = '65a1b2c3d4e5f60718293a50';
const RUNS = { [RUN_ID]: { id: RUN_ID, name: 'Run-9', rows: [{ testCaseId: 'TC-1', iterationIndex: 0 }, { testCaseId: 'TC-5', iterationIndex: 0 }] } };

function fakeClients({ versions = { 'TC-1': { 1: loginSpec(), 2: loginSpec() } }, elements = loginElements(), down = null, environments = ENVIRONMENTS, runs = RUNS, summaries = { 'TC-1': 'Log in' }, groups = {}, datasets = { 'TC-1': { columns: ['email', 'note'], rows: [['ann@example.com', 'a'], ['bob@example.com', 'b'], ['cy@example.com', 'c']] } } } = {}) {
  const calls = [];
  return {
    calls,
    async getTestCaseDataset(req, testCaseId) {
      calls.push(['getTestCaseDataset', testCaseId]);
      return datasets[testCaseId] || null;
    },
    async getGroupVersion(req, id) {
      calls.push(['getGroupVersion', id]);
      return groups[id] ? { version: 1, group: groups[id] } : null;
    },
    async getRun(req, id) {
      calls.push(['getRun', id]);
      if (down === 'testPlanExecutionService') throw new DownstreamError('testPlanExecutionService', 502);
      return runs[id] || null;
    },
    async getTestCaseSummary(req, testCaseId) {
      calls.push(['getTestCaseSummary', testCaseId]);
      if (down === 'testRepoService') throw new DownstreamError('testRepoService', 502);
      return summaries[testCaseId] || null;
    },
    async getTestVersion(req, testCaseId, version) {
      calls.push(['getTestVersion', req.projectScope.projectId, testCaseId, version]);
      if (down === 'automationService') throw new DownstreamError('automationService', 502);
      const all = versions[testCaseId];
      if (!all) return null;
      const n = version === undefined ? Math.max(...Object.keys(all).map(Number)) : version;
      return all[n] ? { version: n, spec: all[n] } : null;
    },
    async getEnvironment(req, id) {
      calls.push(['getEnvironment', id]);
      if (down === 'releaseService') throw new DownstreamError('releaseService', 502);
      return environments[id] || null;
    },
    async resolveElements(req, application, names) {
      calls.push(['resolveElements', application, names]);
      if (down === 'objectRepoService') throw new DownstreamError('objectRepoService', 502);
      const found = elements.filter((e) => names.includes(e.name));
      return { elements: found, missing: names.filter((n) => !found.some((e) => e.name === n)) };
    }
  };
}

function buildApp({ projectId = 7, role = 'admin', store = memoryStore(Job), now, clients = fakeClients(), settings = memoryStore(EnvironmentSettings), nextSequence } = {}) {
  const order = [];
  const audits = [];
  let seq = store.docs.length;
  const router = createJobsRouter({
    protect: () => (req, res, next) => {
      order.push('protect');
      req.kauth = { grant: { access_token: { content: { sub: 'user-sub' } } } };
      next();
    },
    scope: () => (req, res, next) => {
      order.push('scope');
      req.projectScope = { projectId, role, status: 'active', project: { id: projectId } };
      next();
    },
    authorizeFn: (action) => (req, res, next) => {
      order.push(`authorize:${action}`);
      if (!roleCan(role, action)) return res.status(403).json({ success: false, error: 'forbidden' });
      next();
    },
    Job: store,
    EnvironmentSettings: settings,
    nextSequence: nextSequence || (async () => ++seq),
    auditFn: async (req, details) => void audits.push(details),
    clients,
    now
  });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/jobs', router);
  app.use(errorHandler);
  return { app, order, audits, store, clients };
}

const queue = (app, body = loginJob()) => request(app).post('/api/v1/jobs').send(body);

let consoleLog;
beforeAll(() => {
  consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => consoleLog.mockRestore());

describe('route order', () => {
  test('every route runs protect → scope → authorize(action)', async () => {
    const { app, order } = buildApp();
    await queue(app);
    await request(app).get('/api/v1/jobs');
    await request(app).get('/api/v1/jobs/JOB-1');
    await request(app).post('/api/v1/jobs/JOB-1/cancel');
    expect(order).toEqual([
      'protect', 'scope', 'authorize:run_automation',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:run_automation'
    ]);
  });

  test('a viewer cannot queue or cancel', async () => {
    const { app } = buildApp({ role: 'viewer' });
    expect((await queue(app)).status).toBe(403);
    expect((await request(app).post('/api/v1/jobs/JOB-1/cancel')).status).toBe(403);
  });

  test('a contributor can queue and cancel: both need run_automation (AM-06)', async () => {
    const { app } = buildApp({ role: 'contributor' });
    const queued = await queue(app);
    expect(queued.status).toBe(201);
    expect((await request(app).post(`/api/v1/jobs/${queued.body.data.jobId}/cancel`)).status).toBe(200);
  });
});

describe('POST /api/v1/jobs — queue a job', () => {
  test('queues a valid job', async () => {
    const { app } = buildApp();
    const resp = await queue(app);
    expect(resp.status).toBe(201);
    expect(resp.body.data).toMatchObject({
      jobId: 'JOB-1',
      projectId: 7,
      status: 'queued',
      browser: 'chromium',
      requiredCapabilities: ['engine:playwright', 'browser:chromium'],
      runnerId: null,
      steps: [],
      createdBy: 'user-sub'
    });
    expect(resp.body.data.queuedAt).toBeTruthy();
  });

  test('ignores projectId, status, runnerId, requiredCapabilities and secrets in the body', async () => {
    const { app, store } = buildApp();
    const resp = await queue(app, {
      ...loginJob(),
      projectId: 99,
      status: 'passed',
      runnerId: 'RNR-9',
      requiredCapabilities: [],
      secrets: { loginPassword: 'hunter2' }
    });
    expect(resp.status).toBe(201);
    expect(resp.body.data).toMatchObject({ projectId: 7, status: 'queued', runnerId: null });
    expect(resp.body.data.requiredCapabilities).toEqual(['engine:playwright', 'browser:chromium']);
    expect(JSON.stringify(store.docs[0].toObject())).not.toContain('hunter2');
  });

  test('a firefox job needs browser:firefox', async () => {
    const { app } = buildApp();
    const resp = await queue(app, { ...loginJob(), browser: 'firefox' });
    expect(resp.body.data.requiredCapabilities).toEqual(['engine:playwright', 'browser:firefox']);
  });

  test('400 with field errors for an invalid spec', async () => {
    const { app } = buildApp();
    const body = loginJob();
    body.spec.steps[0] = { clik: { element: 'A.B' } };
    const resp = await queue(app, body);
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('The test is not a valid srckube/v1 spec');
    expect(resp.body.errors).toEqual([expect.objectContaining({ path: 'steps[0]' })]);
  });

  test('400 when the spec is missing', async () => {
    const { app } = buildApp();
    const { spec, ...rest } = loginJob();
    expect((await queue(app, rest)).status).toBe(400);
  });

  test('a spec with select and press queues (RC-02)', async () => {
    const { app } = buildApp();
    const body = loginJob();
    body.spec.steps.push({ select: { element: 'Login.Email', option: '1 day' } }, { press: { element: 'Login.Email', key: 'Enter' } });
    const resp = await queue(app, body);
    expect(resp.status).toBe(201);
  });

  test('400 for a step a web runner cannot run yet', async () => {
    const { app } = buildApp();
    const body = loginJob();
    body.spec.steps.push({ apiRequest: { method: 'GET', url: 'http://x' } });
    const resp = await queue(app, body);
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('Step 6 (apiRequest) cannot run on a web runner yet');
  });

  test('400 when an element has no locators', async () => {
    const { app } = buildApp();
    const body = loginJob();
    body.elements = body.elements.filter((e) => e.name !== 'Home.Banner');
    const resp = await queue(app, body);
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('Element Home.Banner has no locators in elements');
  });

  test('400 for a malformed locator', async () => {
    const { app } = buildApp();
    for (const bad of [[], [{ strategy: 'magic', value: 'x' }], [{ strategy: 'css' }], [{ strategy: 'css', value: 'a', name: 3 }], 'css=a']) {
      const body = loginJob();
      body.elements[0].locators = bad;
      const resp = await queue(app, body);
      expect(resp.status).toBe(400);
      expect(resp.body.error).toContain('Login.Email');
    }
  });

  test('400 when env or data lacks a referenced value', async () => {
    const { app } = buildApp();
    let resp = await queue(app, { ...loginJob(), env: [] });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('No value for env.baseUrl');
    resp = await queue(app, { ...loginJob(), data: [] });
    expect(resp.body.error).toBe('No value for data.email');
  });

  test('400 when env or data is not a list of names with text values', async () => {
    const { app } = buildApp();
    const envError = 'env must be a list of { name, value } with text values and no repeated names';
    for (const env of [{ baseUrl: 'x' }, [{ name: 'baseUrl', value: 3 }], [{ value: 'x' }], ['x'], [{ name: 'baseUrl', value: 'a' }, { name: 'baseUrl', value: 'b' }]]) {
      expect((await queue(app, { ...loginJob(), env })).body.error).toBe(envError);
    }
    expect((await queue(app, { ...loginJob(), data: 'x' })).body.error).toBe('data must be a list of { name, value } with text values and no repeated names');
  });

  test('stores names that contain dots', async () => {
    const { app, store } = buildApp();
    const body = loginJob();
    body.spec.steps[1].fill.value = '${data.user.email}';
    body.data = [{ name: 'user.email', value: 'ann@example.com' }];
    expect((await queue(app, body)).status).toBe(201);
    expect(store.docs[0].toObject().data).toEqual([{ name: 'user.email', value: 'ann@example.com' }]);
  });

  test('400 when elements is not a list of named locators', async () => {
    const { app } = buildApp();
    const dup = [...loginElements(), loginElements()[0]];
    for (const elements of [null, { 'Login.Email': [] }, ['x'], [{ locators: [] }], dup]) {
      const resp = await queue(app, { ...loginJob(), elements });
      expect(resp.status).toBe(400);
      expect(resp.body.error).toBe('elements must be a list of { name, locators } with no repeated names');
    }
  });

  test('400 for an unknown browser', async () => {
    const { app } = buildApp();
    expect((await queue(app, { ...loginJob(), browser: 'ie' })).status).toBe(400);
  });

  test('secret references need no value', async () => {
    const { app } = buildApp();
    expect((await queue(app)).status).toBe(201);
  });

  test('is audited', async () => {
    const { app, audits } = buildApp();
    await queue(app);
    expect(audits).toEqual([expect.objectContaining({ entityType: 'job', entityId: 'JOB-1', action: 'create' })]);
  });
});

describe('POST /api/v1/jobs — queue a stored test', () => {
  const stored = (over = {}) => ({
    testCaseId: 'TC-1',
    env: [{ name: 'baseUrl', value: 'http://localhost:4100' }],
    data: [{ name: 'email', value: 'ann@example.com' }],
    ...over
  });

  test('takes the latest version and the current locators, and records both ids', async () => {
    const { app, clients } = buildApp();
    const resp = await queue(app, stored());
    expect(resp.status).toBe(201);
    expect(resp.body.data).toMatchObject({ testCaseId: 'TC-1', automationVersion: 2, status: 'queued', spec: loginSpec() });
    expect(resp.body.data.elements).toEqual(loginElements());
    expect(clients.calls).toEqual([
      ['getTestVersion', 7, 'TC-1', undefined],
      ['resolveElements', 'login-fixture', ['Login.Email', 'Login.Password', 'Login.SignIn', 'Home.Banner']],
      ['getTestCaseSummary', 'TC-1']
    ]);
  });

  test('runs a given version', async () => {
    const { app } = buildApp();
    const resp = await queue(app, stored({ version: 1 }));
    expect(resp.status).toBe(201);
    expect(resp.body.data.automationVersion).toBe(1);
  });

  test.each([
    ['text', '1'],
    ['zero', 0],
    ['a fraction', 1.5]
  ])('a version that is %s is 400', async (_label, version) => {
    const { app } = buildApp();
    expect((await queue(app, stored({ version }))).status).toBe(400);
  });

  test('both a spec and a testCaseId is 400', async () => {
    const { app, store } = buildApp();
    const resp = await queue(app, { ...loginJob(), testCaseId: 'TC-1' });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('Send either spec or testCaseId, not both');
    expect(store.docs).toHaveLength(0);
  });

  test('a malformed testCaseId is 400 and asks nobody', async () => {
    const { app, clients } = buildApp();
    expect((await queue(app, stored({ testCaseId: 'TC-x' }))).status).toBe(400);
    expect(clients.calls).toEqual([]);
  });

  test('a test case with no automated test is 404', async () => {
    const { app } = buildApp();
    const resp = await queue(app, stored({ testCaseId: 'TC-9' }));
    expect(resp.status).toBe(404);
    expect(resp.body.error).toBe('TC-9 has no automated test');
  });

  test('an unknown version is 404', async () => {
    const { app } = buildApp();
    const resp = await queue(app, stored({ version: 3 }));
    expect(resp.status).toBe(404);
    expect(resp.body.error).toBe('TC-1 has no version 3');
  });

  test('an element missing from the object repository is 400 naming it', async () => {
    const { app, store } = buildApp({ clients: fakeClients({ elements: loginElements().filter((e) => e.name !== 'Home.Banner') }) });
    const resp = await queue(app, stored());
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('Element Home.Banner is not in the object repository for login-fixture');
    expect(store.docs).toHaveLength(0);
  });

  test('a stored test still needs its env and data values', async () => {
    const { app } = buildApp();
    const resp = await queue(app, stored({ data: [] }));
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('No value for data.email');
  });

  test.each([['automationService'], ['objectRepoService']])('%s unreachable is 502 naming it', async (service) => {
    const { app, store } = buildApp({ clients: fakeClients({ down: service }) });
    const resp = await queue(app, stored());
    expect(resp.status).toBe(502);
    expect(resp.body.error).toBe(`Could not reach ${service}`);
    expect(store.docs).toHaveLength(0);
  });

  test('a 403 from automationService is passed on', async () => {
    const clients = fakeClients();
    clients.getTestVersion = async () => {
      throw new DownstreamError('automationService', 403, 'Not a member of this project');
    };
    const { app } = buildApp({ clients });
    const resp = await queue(app, stored());
    expect(resp.status).toBe(403);
    expect(resp.body.error).toBe('Not a member of this project');
  });

  test('an inline job records no test case or version', async () => {
    const { app, clients } = buildApp();
    const resp = await queue(app, loginJob());
    expect(resp.status).toBe(201);
    expect(resp.body.data.testCaseId).toBeUndefined();
    expect(resp.body.data.automationVersion).toBeUndefined();
    expect(clients.calls).toEqual([]);
  });

  test('the job is a snapshot: a later locator change does not reach it', async () => {
    const elements = loginElements();
    const { app } = buildApp({ clients: fakeClients({ elements }) });
    const resp = await queue(app, stored());
    elements[0].locators = [{ strategy: 'css', value: '#changed' }];
    const job = await request(app).get(`/api/v1/jobs/${resp.body.data.jobId}`);
    expect(job.body.data.elements[0].locators).toEqual([{ strategy: 'label', value: 'Email' }]);
  });
});

describe('reading jobs', () => {
  test('list and get are scoped to the project', async () => {
    const store = memoryStore(Job);
    const a = buildApp({ projectId: 7, store });
    const b = buildApp({ projectId: 8, store });
    await queue(a.app);
    await queue(b.app);
    const listA = await request(a.app).get('/api/v1/jobs');
    expect(listA.body.data.map((j) => j.projectId)).toEqual([7]);
    expect((await request(a.app).get('/api/v1/jobs/JOB-2')).status).toBe(404);
    expect((await request(a.app).get('/api/v1/jobs/JOB-1')).body.data.jobId).toBe('JOB-1');
  });

  test('list is newest first and filters by status', async () => {
    const { app, store } = buildApp();
    await queue(app);
    await queue(app);
    store.docs[0].status = 'passed';
    expect((await request(app).get('/api/v1/jobs')).body.data.map((j) => j.jobId)).toEqual(['JOB-2', 'JOB-1']);
    expect((await request(app).get('/api/v1/jobs?status=passed')).body.data.map((j) => j.jobId)).toEqual(['JOB-1']);
  });

  test('a malformed job id is 404', async () => {
    const { app } = buildApp();
    expect((await request(app).get('/api/v1/jobs/nope')).status).toBe(404);
  });

  test('a running job with no report for 5 minutes reads as error', async () => {
    let clock = new Date('2026-12-19T10:00:00Z');
    const { app, store } = buildApp({ now: () => clock });
    await queue(app);
    Object.assign(store.docs[0], { status: 'running', runnerId: 'RNR-1', lastReportAt: clock });
    clock = new Date('2026-12-19T10:04:59Z');
    expect((await request(app).get('/api/v1/jobs/JOB-1')).body.data.status).toBe('running');
    clock = new Date('2026-12-19T10:05:01Z');
    const job = (await request(app).get('/api/v1/jobs/JOB-1')).body.data;
    expect(job.status).toBe('error');
    expect(job.error).toEqual({ kind: 'error', message: 'The runner stopped reporting' });
    expect(job.finishedAt).toBeTruthy();
  });
});

describe('POST /api/v1/jobs/:jobId/cancel', () => {
  test('a queued job is cancelled at once', async () => {
    const { app, audits } = buildApp();
    await queue(app);
    const resp = await request(app).post('/api/v1/jobs/JOB-1/cancel');
    expect(resp.status).toBe(200);
    expect(resp.body.data).toMatchObject({ status: 'cancelled' });
    expect(resp.body.data.finishedAt).toBeTruthy();
    expect(audits.map((a) => a.action)).toEqual(['create', 'cancel']);
  });

  test('a running job is asked to stop', async () => {
    const { app, store } = buildApp();
    await queue(app);
    Object.assign(store.docs[0], { status: 'running', runnerId: 'RNR-1', lastReportAt: new Date() });
    const resp = await request(app).post('/api/v1/jobs/JOB-1/cancel');
    expect(resp.body.data).toMatchObject({ status: 'running', cancelRequested: true });
  });

  test('a finished job is 409', async () => {
    const { app, store } = buildApp();
    await queue(app);
    store.docs[0].status = 'passed';
    const resp = await request(app).post('/api/v1/jobs/JOB-1/cancel');
    expect(resp.status).toBe(409);
    expect(resp.body.error).toBe('JOB-1 has already finished');
  });

  test("another project's job is 404", async () => {
    const store = memoryStore(Job);
    await queue(buildApp({ projectId: 8, store }).app);
    expect((await request(buildApp({ projectId: 7, store }).app).post('/api/v1/jobs/JOB-1/cancel')).status).toBe(404);
  });
});

describe('queueing against an environment (AM-16, EX-03)', () => {
  const settingsWith = async (doc) => {
    const settings = memoryStore(EnvironmentSettings);
    await settings.create({ projectId: 7, rev: 1, ...doc });
    return settings;
  };
  const sealed = (name) => ({ name, value: 'enc:v1:t1:aaa:bbb:ccc', updatedAt: new Date(), updatedBy: 'u' });
  const withoutEnv = () => {
    const body = loginJob();
    delete body.env;
    return body;
  };

  test('env comes from the environment: baseUrl from its URL, then its variables', async () => {
    const settings = await settingsWith({ environmentId: STAGING, variables: [{ name: 'region', value: 'eu' }] });
    const { app, store } = buildApp({ settings });
    const resp = await queue(app, { ...withoutEnv(), environmentId: STAGING, env: [{ name: 'extra', value: 'x' }] });
    expect(resp.status).toBe(201);
    expect(resp.body.data).toMatchObject({ environmentId: STAGING, environmentName: 'Staging' });
    expect(store.docs[0].toJSON().env).toEqual([
      { name: 'baseUrl', value: 'https://staging.example' },
      { name: 'region', value: 'eu' },
      { name: 'extra', value: 'x' }
    ]);
  });

  test('an environment with no settings still gives baseUrl', async () => {
    const { app } = buildApp();
    const resp = await queue(app, { ...withoutEnv(), environmentId: STAGING });
    expect(resp.status).toBe(201);
    expect(resp.body.data.env).toEqual([{ name: 'baseUrl', value: 'https://staging.example' }]);
  });

  test('the body cannot override a name the environment defines (its secrets would follow)', async () => {
    const settings = await settingsWith({ environmentId: STAGING, variables: [{ name: 'region', value: 'eu' }] });
    const { app, store } = buildApp({ settings });
    const resp = await queue(app, { ...withoutEnv(), environmentId: STAGING, env: [{ name: 'baseUrl', value: 'https://evil.example' }] });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(/baseUrl.*Staging/);
    expect((await queue(app, { ...withoutEnv(), environmentId: STAGING, env: [{ name: 'region', value: 'us' }] })).status).toBe(400);
    expect(store.docs).toHaveLength(0);
  });

  test('a protected environment needs run_protected_environments: contributor 403, manager 201', async () => {
    const settings = await settingsWith({ environmentId: PROD, protected: true, url: 'https://prod.example' });
    const refused = await queue(buildApp({ role: 'contributor', settings }).app, { ...withoutEnv(), environmentId: PROD });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe('Prod is protected: running against it needs run_protected_environments');
    expect((await queue(buildApp({ role: 'manager', settings }).app, { ...withoutEnv(), environmentId: PROD })).status).toBe(201);
  });

  test('baseUrl can never come from the body when an environment is picked, even one with no URL (review fix)', async () => {
    const { app } = buildApp();
    const resp = await queue(app, { ...withoutEnv(), environmentId: NO_URL, env: [{ name: 'baseUrl', value: 'https://evil.example' }] });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(/baseUrl/);
  });

  test('a protected environment whose URL changed since it was confirmed is refused until reconfirmed (review fix)', async () => {
    const settings = await settingsWith({ environmentId: PROD, protected: true, url: 'https://old-prod.example' });
    const resp = await queue(buildApp({ role: 'manager', settings }).app, { ...withoutEnv(), environmentId: PROD });
    expect(resp.status).toBe(409);
    expect(resp.body.error).toMatch(/Prod's URL changed since it was confirmed/);
  });

  test('the job records whether its environment was protected when queued (review fix)', async () => {
    const settings = await settingsWith({ environmentId: PROD, protected: true, url: 'https://prod.example' });
    const resp = await queue(buildApp({ role: 'manager', settings }).app, { ...withoutEnv(), environmentId: PROD });
    expect(resp.body.data.protectedAtQueue).toBe(true);
    expect((await queue(buildApp().app, { ...withoutEnv(), environmentId: STAGING })).body.data.protectedAtQueue).toBe(false);
  });

  test('secretNames: the secrets the spec uses that the environment holds; no value is stored', async () => {
    const settings = await settingsWith({ environmentId: STAGING, secrets: [sealed('loginPassword'), sealed('unused')] });
    const { app, store } = buildApp({ settings });
    const resp = await queue(app, { ...withoutEnv(), environmentId: STAGING });
    expect(resp.body.data.secretNames).toEqual(['loginPassword']);
    expect(JSON.stringify(store.docs[0].toJSON())).not.toContain('enc:v1');
  });

  test('a stored test can be queued against an environment too', async () => {
    const { app } = buildApp();
    const resp = await queue(app, { testCaseId: 'TC-1', environmentId: STAGING, data: [{ name: 'email', value: 'ann@example.com' }] });
    expect(resp.status).toBe(201);
    expect(resp.body.data).toMatchObject({ testCaseId: 'TC-1', environmentId: STAGING });
  });

  test('an unknown or malformed environment is 404; releaseService down is 502', async () => {
    const { app } = buildApp();
    expect((await queue(app, { ...withoutEnv(), environmentId: '65a1b2c3d4e5f60718293a4d' })).status).toBe(404);
    expect((await queue(app, { ...withoutEnv(), environmentId: 'staging' })).status).toBe(404);
    expect((await queue(buildApp({ clients: fakeClients({ down: 'releaseService' }) }).app, { ...withoutEnv(), environmentId: STAGING })).status).toBe(502);
  });

  test('without an environment nothing changes: secretNames is empty', async () => {
    const { app } = buildApp();
    const resp = await queue(app);
    expect(resp.status).toBe(201);
    expect(resp.body.data.secretNames).toEqual([]);
    expect(resp.body.data.environmentId).toBeUndefined();
  });
});

describe('where a stored test’s result goes (RS-01)', () => {
  const stored = (over = {}) => ({
    testCaseId: 'TC-1',
    env: [{ name: 'baseUrl', value: 'http://localhost:4100' }],
    data: [{ name: 'email', value: 'ann@example.com' }],
    ...over
  });

  test('records the test case summary for the run row', async () => {
    const resp = await queue(buildApp().app, stored());
    expect(resp.status).toBe(201);
    expect(resp.body.data.testCaseSummary).toBe('Log in');
  });

  test('a summary lookup that fails does not stop the queue', async () => {
    const resp = await queue(buildApp({ clients: fakeClients({ down: 'testRepoService' }) }).app, stored());
    expect(resp.status).toBe(201);
    expect(resp.body.data.testCaseSummary).toBeUndefined();
  });

  test('a named run is checked and recorded', async () => {
    const { app, clients } = buildApp();
    const resp = await queue(app, stored({ testExecutionId: RUN_ID }));
    expect(resp.status).toBe(201);
    expect(resp.body.data).toMatchObject({ testExecutionId: RUN_ID, runName: 'Run-9' });
    expect(clients.calls).toContainEqual(['getRun', RUN_ID]);
  });

  test('a run needs a stored test', async () => {
    const resp = await queue(buildApp().app, { ...loginJob(), testExecutionId: RUN_ID });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('testExecutionId needs a stored test (testCaseId)');
  });

  test.each([['not an id', 'Run-9'], ['unknown', '65a1b2c3d4e5f60718293a99']])('a run that is %s is 404', async (_, id) => {
    const { app, store } = buildApp();
    const resp = await queue(app, stored({ testExecutionId: id }));
    expect(resp.status).toBe(404);
    expect(resp.body.error).toBe('Run not found');
    expect(store.docs).toHaveLength(0);
  });

  test('a run without a row for the test case is refused', async () => {
    const runs = { [RUN_ID]: { id: RUN_ID, name: 'Run-9', rows: [{ testCaseId: 'TC-5', iterationIndex: 0 }] } };
    const resp = await queue(buildApp({ clients: fakeClients({ runs }) }).app, stored({ testExecutionId: RUN_ID }));
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('Run-9 has no row for TC-1');
    // PB-06 (ruling 3): the case being in the run is enough; a missing iteration row is added with the result.
    const onlyLater = { [RUN_ID]: { id: RUN_ID, name: 'Run-9', rows: [{ testCaseId: 'TC-1', iterationIndex: 1 }] } };
    expect((await queue(buildApp({ clients: fakeClients({ runs: onlyLater }) }).app, stored({ testExecutionId: RUN_ID }))).status).toBe(201);
  });

  test('an unreachable testPlanExecutionService is 502', async () => {
    const resp = await queue(buildApp({ clients: fakeClients({ down: 'testPlanExecutionService' }) }).app, stored({ testExecutionId: RUN_ID }));
    expect(resp.status).toBe(502);
  });

  test('the environment’s numeric id is kept for the run', async () => {
    const environments = { [STAGING]: { ...ENVIRONMENTS[STAGING], numericId: 4 } };
    const { env, ...rest } = stored();
    const resp = await queue(buildApp({ clients: fakeClients({ environments }) }).app, { ...rest, environmentId: STAGING });
    expect(resp.status).toBe(201);
    expect(resp.body.data.environmentNumericId).toBe(4);
  });
});

// AD-05: step groups are expanded when a stored test is queued, so runners only
// see plain steps; AD-04/06/07's keywords are web keywords.
describe('queueing a stored test that uses step groups (AD-05)', () => {
  const loginGroup = {
    spec: 'srckube/v1',
    group: 'SS-4',
    application: 'login-fixture',
    params: ['user'],
    steps: [{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: '${params.user}' } }, { useGroup: { group: 'SS-5' } }]
  };
  const submitGroup = { spec: 'srckube/v1', group: 'SS-5', application: 'login-fixture', params: [], steps: [{ click: { element: 'Login.SignIn' } }] };
  const usingGroups = () => ({
    ...loginSpec(),
    steps: [{ useGroup: { group: 'SS-4', with: [{ name: 'user', value: '${data.email}' }] } }, { capture: { element: 'Home.Banner', as: 'hello' } }, { expectTitle: { contains: 'Home' } }, { wait: { seconds: 1 } }]
  });

  test('the job holds the expanded steps with parameters filled, and the elements the groups use', async () => {
    const clients = fakeClients({ versions: { 'TC-1': { 3: usingGroups() } }, groups: { 'SS-4': loginGroup, 'SS-5': submitGroup } });
    const { app, store } = buildApp({ clients });
    const resp = await queue(app, { testCaseId: 'TC-1', data: [{ name: 'email', value: 'ann@example.com' }], env: [{ name: 'baseUrl', value: 'http://x' }] });
    expect(resp.status).toBe(201);
    const job = store.docs[0];
    expect(job.spec.steps).toEqual([
      { open: { url: '${env.baseUrl}/login' } },
      { fill: { element: 'Login.Email', value: '${data.email}' } },
      { click: { element: 'Login.SignIn' } },
      { capture: { element: 'Home.Banner', as: 'hello' } },
      { expectTitle: { contains: 'Home' } },
      { wait: { seconds: 1 } }
    ]);
    expect(Array.from(job.elements, (e) => e.name).sort()).toEqual(['Home.Banner', 'Login.Email', 'Login.SignIn']);
    expect(clients.calls.filter((c) => c[0] === 'getGroupVersion').map((c) => c[1])).toEqual(['SS-4', 'SS-5']);
    // Which version of each group ran (review minor).
    expect(Array.from(job.groupVersions, ({ sharedStepId, version }) => ({ sharedStepId, version }))).toEqual([{ sharedStepId: 'SS-4', version: 1 }, { sharedStepId: 'SS-5', version: 1 }]);
  });

  test('a group with no automated steps, or a missing parameter, is 400 and queues nothing', async () => {
    const none = buildApp({ clients: fakeClients({ versions: { 'TC-1': { 3: usingGroups() } }, groups: {} }) });
    const r1 = await queue(none.app, { testCaseId: 'TC-1', data: [{ name: 'email', value: 'a' }], env: [{ name: 'baseUrl', value: 'http://x' }] });
    expect(r1.status).toBe(400);
    expect(r1.body.error).toMatch(/SS-4 has no automated steps/);
    const noParam = { ...usingGroups(), steps: [{ useGroup: { group: 'SS-4' } }] };
    const missing = buildApp({ clients: fakeClients({ versions: { 'TC-1': { 3: noParam } }, groups: { 'SS-4': loginGroup, 'SS-5': submitGroup } }) });
    const r2 = await queue(missing.app, { testCaseId: 'TC-1', env: [{ name: 'baseUrl', value: 'http://x' }] });
    expect(r2.status).toBe(400);
    expect(r2.body.error).toMatch(/needs the parameter user/);
    expect(none.store.docs.concat(missing.store.docs)).toHaveLength(0);
  });

  test('an inline spec with a step group is refused: groups run from a saved test', async () => {
    const { app } = buildApp();
    const resp = await queue(app, { ...loginJob(), spec: { ...loginSpec(), steps: [{ useGroup: { group: 'SS-4' } }] } });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(/Step groups run from a saved test/);
  });
});

// PB-06 / PB-04: a stored test run once per dataset row, on a chosen browser,
// headed or not, with a viewport and locale.
describe('data rows and run options (PB-06, PB-04)', () => {
  const env = [{ name: 'baseUrl', value: 'http://x' }];

  test('dataRows "all" queues one job per row, sharing a batch, each with its row as data', async () => {
    const { app, store } = buildApp();
    const resp = await queue(app, { testCaseId: 'TC-1', env, dataRows: 'all' });
    expect(resp.status).toBe(201);
    expect(resp.body.batchId).toMatch(/^BAT-[0-9]+$/);
    expect(resp.body.jobs).toHaveLength(3);
    expect(resp.body.data.jobId).toBe(resp.body.jobs[0].jobId);
    expect(store.docs.map((j) => [j.iterationIndex, j.batchId === resp.body.batchId, Array.from(j.data, (d) => `${d.name}=${d.value}`).join('&')])).toEqual([
      [0, true, 'email=ann@example.com&note=a'],
      [1, true, 'email=bob@example.com&note=b'],
      [2, true, 'email=cy@example.com&note=c']
    ]);
    expect(Array.from(store.docs[1].iterationValues, ({ name, value }) => ({ name, value }))).toEqual([{ name: 'email', value: 'bob@example.com' }, { name: 'note', value: 'b' }]);
  });

  test('dataRows picks rows by number', async () => {
    const { app, store } = buildApp();
    const resp = await queue(app, { testCaseId: 'TC-1', env, dataRows: [2] });
    expect(resp.status).toBe(201);
    expect(store.docs.map((j) => j.iterationIndex)).toEqual([2]);
  });

  test.each([
    ['no dataset bound', { dataRows: 'all' }, { datasets: {} }, /TC-1 has no dataset/],
    ['a row past the end', { dataRows: [3] }, {}, /row 3/],
    ['rows as text', { dataRows: 'some' }, {}, /dataRows/],
    ['rows with an inline spec', { dataRows: 'all', spec: loginSpec(), testCaseId: undefined }, {}, /stored test/],
    ['data and dataRows together', { dataRows: 'all', data: [{ name: 'email', value: 'x' }] }, {}, /either data or dataRows/],
    ['a row missing a needed value', { dataRows: 'all' }, { datasets: { 'TC-1': { columns: ['note'], rows: [['a']] } } }, /Row 0 has no value for data.email/]
  ])('%s is 400 and queues nothing', async (_l, body, over, message) => {
    const { app, store } = buildApp({ clients: fakeClients(over) });
    const b = { testCaseId: 'TC-1', env, ...body };
    for (const k of Object.keys(b)) if (b[k] === undefined) delete b[k];
    const resp = await queue(app, b);
    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(message);
    expect(store.docs).toHaveLength(0);
  });

  test('headed, viewport and locale are kept on the job; bad ones are 400', async () => {
    const { app, store } = buildApp();
    const ok = await queue(app, { testCaseId: 'TC-1', env, data: [{ name: 'email', value: 'a' }], browser: 'firefox', headed: true, viewport: { width: 1280, height: 720 }, locale: 'en-GB' });
    expect(ok.status).toBe(201);
    expect(store.docs[0]).toMatchObject({ browser: 'firefox', headed: true, locale: 'en-GB' });
    expect(store.docs[0].viewport).toMatchObject({ width: 1280, height: 720 });
    expect(Array.from(store.docs[0].requiredCapabilities)).toEqual(['engine:playwright', 'browser:firefox']);
    for (const bad of [{ headed: 'yes' }, { viewport: { width: 100, height: 720 } }, { viewport: { width: 1280 } }, { locale: 'english please' }]) {
      const r = await queue(app, { testCaseId: 'TC-1', env, data: [{ name: 'email', value: 'a' }], ...bad });
      expect(r.status).toBe(400);
    }
  });

  test('GET /jobs?batchId lists a batch', async () => {
    const { app } = buildApp();
    const made = await queue(app, { testCaseId: 'TC-1', env, dataRows: 'all' });
    await queue(app, { testCaseId: 'TC-1', env, data: [{ name: 'email', value: 'x' }] });
    const list = await request(app).get(`/api/v1/jobs?batchId=${made.body.batchId}`);
    expect(list.body.data.map((j) => j.iterationIndex).sort()).toEqual([0, 1, 2]);
  });
});

describe('a batch that fails part way (review I5)', () => {
  test('leaves no claimable job behind: the ones already queued are cancelled', async () => {
    let n = 0;
    const store = memoryStore(Job);
    const { app } = buildApp({
      store,
      nextSequence: async () => {
        n += 1;
        if (n === 2) throw new Error('sequence store down');
        return n;
      }
    });
    const resp = await queue(app, { testCaseId: 'TC-1', env: [{ name: 'baseUrl', value: 'http://x' }], dataRows: 'all' });
    expect(resp.status).toBe(500);
    expect(store.docs.filter((j) => j.status === 'queued')).toHaveLength(0);
    expect(store.docs.every((j) => j.status === 'cancelled')).toBe(true);
  });
});

