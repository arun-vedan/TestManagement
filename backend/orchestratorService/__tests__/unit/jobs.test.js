// Job routes (EX-05, EX-06), through Express with the real validator and the
// real service-core error handler. Stand-ins: auth middleware stubs that
// record their order, an in-memory store of real mongoose documents, and an
// audit recorder. The live suite (../jobs.api.test.js) covers the real stack.

const express = require('express');
const request = require('supertest');
const { errorHandler } = require('@srckube/service-core');
const Job = require('../../models/job');
const { createJobsRouter } = require('../../routes/jobs');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');
const { loginJob, loginElements } = require('../../testHelpers/fixtures');

function buildApp({ projectId = 7, role = 'admin', store = memoryStore(Job), now } = {}) {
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
      const allowed = { admin: ['read', 'write', 'delete'], viewer: ['read'] }[role];
      if (!allowed.includes(action)) return res.status(403).json({ success: false, error: 'forbidden' });
      next();
    },
    Job: store,
    nextSequence: async () => ++seq,
    auditFn: async (req, details) => void audits.push(details),
    now
  });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/jobs', router);
  app.use(errorHandler);
  return { app, order, audits, store };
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
      'protect', 'scope', 'authorize:write',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:write'
    ]);
  });

  test('a viewer cannot queue or cancel', async () => {
    const { app } = buildApp({ role: 'viewer' });
    expect((await queue(app)).status).toBe(403);
    expect((await request(app).post('/api/v1/jobs/JOB-1/cancel')).status).toBe(403);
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

  test('400 for a step a web runner cannot run yet', async () => {
    const { app } = buildApp();
    const body = loginJob();
    body.spec.steps.push({ 'api.request': { method: 'GET', url: 'http://x' } });
    const resp = await queue(app, body);
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('Step 6 (api.request) cannot run on a web runner yet');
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
