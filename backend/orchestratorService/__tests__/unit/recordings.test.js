// Recording from a test case (RC-01, RC-05): queue a record job to one of the
// project's online runners, read it while it records, stop it. Real Express,
// real models in an in-memory store, stub auth and fake downstream clients.

const express = require('express');
const request = require('supertest');
const { errorHandler } = require('@srckube/service-core');
const Job = require('../../models/job');
const Runner = require('../../models/runner');
const EnvironmentSettings = require('../../models/environmentSettings');
const { createRecordingsRouter } = require('../../routes/recordings');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');
const { stubAuth } = require('../../../shared/test-utils/stubAuth');
const { loginSpec, loginElements } = require('../../testHelpers/fixtures');
const { DownstreamError } = require('../../lib/clients');

const STAGING = '65a1b2c3d4e5f60718293a4b';
const PROD = '65a1b2c3d4e5f60718293a4c';
const NOW = new Date('2026-12-26T10:00:00Z');

function fakeClients({ versions = { 'TC-1': { 2: loginSpec() } }, summaries = { 'TC-1': 'Log in', 'TC-2': 'New one' }, down = null, groups = {} } = {}) {
  const calls = [];
  return {
    calls,
    async getGroupVersion(req, id) {
      return groups[id] ? { version: 1, group: groups[id] } : null;
    },
    async getTestVersion(req, testCaseId) {
      calls.push(['getTestVersion', testCaseId]);
      if (down === 'automationService') throw new DownstreamError('automationService', 502);
      const all = versions[testCaseId];
      if (!all) return null;
      const n = Math.max(...Object.keys(all).map(Number));
      return { version: n, spec: all[n] };
    },
    async getTestCaseSummary(req, testCaseId) {
      calls.push(['getTestCaseSummary', testCaseId]);
      return summaries[testCaseId] || null;
    },
    async listElements(req, application) {
      calls.push(['listElements', application]);
      if (down === 'objectRepoService') throw new DownstreamError('objectRepoService', 502);
      return application === 'login-fixture' ? loginElements() : [];
    },
    async getEnvironment(req, id) {
      calls.push(['getEnvironment', id]);
      return { [STAGING]: { id: STAGING, name: 'Staging', url: 'https://staging.example' }, [PROD]: { id: PROD, name: 'Prod', url: 'https://prod.example' } }[id] || null;
    }
  };
}

async function buildApp({ projectId = 7, role = 'contributor', clients = fakeClients(), runnerSeen = NOW, runnerStatus = 'online', runnerKind = 'local', runnerOwner = 'user-sub' } = {}) {
  const auth = stubAuth({ projectId, role });
  const jobs = memoryStore(Job);
  const runners = memoryStore(Runner);
  const settings = memoryStore(EnvironmentSettings);
  const audits = [];
  let seq = 0;
  await runners.create({ id: 1, runnerId: 'RNR-1', projectId: 7, name: "Asha's laptop", kind: runnerKind, capabilities: [], tokenHash: 'h1', tokenPrefix: 'srk_rnr_aaaa', status: runnerStatus, lastSeenAt: runnerSeen, createdBy: runnerOwner });
  await runners.create({ id: 2, runnerId: 'RNR-2', projectId: 8, name: 'Other project', kind: 'local', capabilities: [], tokenHash: 'h2', tokenPrefix: 'srk_rnr_bbbb', status: 'online', lastSeenAt: NOW });
  const app = express();
  app.use(express.json());
  app.use(
    '/api/v1/recordings',
    createRecordingsRouter({ ...auth, Job: jobs, Runner: runners, EnvironmentSettings: settings, nextSequence: async () => ++seq, auditFn: async (req, d) => void audits.push(d), clients, now: () => NOW })
  );
  app.use(errorHandler);
  return { app, jobs, runners, settings, audits, order: auth.order, clients };
}

const start = (app, body) => request(app).post('/api/v1/recordings').send(body);
const BODY = { testCaseId: 'TC-1', runnerId: 'RNR-1', application: 'login-fixture', url: 'http://localhost:4100', data: [{ name: 'email', value: 'ann@example.com' }] };

let consoleLog;
beforeAll(() => {
  consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => consoleLog.mockRestore());

describe('POST /recordings', () => {
  test('queues a record job for that runner, from the latest version, with the application elements, and audits it', async () => {
    const { app, jobs, audits, order } = await buildApp();
    const resp = await start(app, { ...BODY, insertAfter: 2, data: [{ name: 'email', value: 'ann@example.com' }] });
    expect(resp.status).toBe(201);
    expect(order).toEqual(['protect', 'scope', 'authorize:author_automation']);
    const job = jobs.docs[0];
    expect(job).toMatchObject({ kind: 'record', targetRunnerId: 'RNR-1', status: 'queued', testCaseId: 'TC-1', automationVersion: 2, projectId: 7 });
    expect(job.record.toObject ? job.record.toObject() : job.record).toEqual({ application: 'login-fixture', url: 'http://localhost:4100', insertAfter: 2, baseVersion: 2 });
    expect(job.spec).toEqual(loginSpec());
    expect(Array.from(job.elements, (e) => e.name)).toEqual(loginElements().map((e) => e.name));
    expect(Array.from(job.env, ({ name, value }) => ({ name, value }))).toEqual([{ name: 'baseUrl', value: 'http://localhost:4100' }]);
    expect(Array.from(job.data, ({ name, value }) => ({ name, value }))).toEqual([{ name: 'email', value: 'ann@example.com' }]);
    expect(resp.body.data.jobId).toBe('JOB-1');
    expect(audits[0]).toMatchObject({ entityType: 'recording', entityId: 'JOB-1', action: 'create' });
  });

  test('a test with no automated test yet starts from an empty spec at step 0', async () => {
    const { app, jobs } = await buildApp();
    const resp = await start(app, { ...BODY, testCaseId: 'TC-2' });
    expect(resp.status).toBe(201);
    expect(jobs.docs[0].spec).toEqual({ spec: 'srckube/v1', testCase: 'TC-2', application: 'login-fixture', steps: [] });
    expect(jobs.docs[0].record.insertAfter).toBe(0);
    expect(jobs.docs[0].record.baseVersion).toBe(0);
  });

  test('inserting defaults to the end', async () => {
    const { app, jobs } = await buildApp();
    await start(app, BODY);
    expect(jobs.docs[0].record.insertAfter).toBe(5);
  });

  test('takes the base URL and the replayed steps’ secrets from an environment', async () => {
    const { app, jobs, settings } = await buildApp();
    await settings.create({ projectId: 7, environmentId: STAGING, protected: false, variables: [{ name: 'region', value: 'eu' }], secrets: [{ name: 'loginPassword', value: 'sealed' }] });
    const resp = await start(app, { testCaseId: 'TC-1', runnerId: 'RNR-1', application: 'login-fixture', environmentId: STAGING, insertAfter: 3, data: [{ name: 'email', value: 'a@b.c' }] });
    expect(resp.status).toBe(201);
    const job = jobs.docs[0];
    expect(job.record.url).toBe('https://staging.example');
    expect(job.environmentName).toBe('Staging');
    expect(Array.from(job.secretNames)).toEqual(['loginPassword']);
    expect(Array.from(job.env, (e) => e.name)).toEqual(['baseUrl', 'region']);
  });

  test('a protected environment needs run_protected_environments', async () => {
    const { app, settings } = await buildApp();
    await settings.create({ projectId: 7, environmentId: PROD, protected: true, url: 'https://prod.example', variables: [], secrets: [] });
    const resp = await start(app, { ...BODY, url: undefined, environmentId: PROD });
    expect(resp.status).toBe(403);
  });

  test.each([
    ['no runner', { runnerId: undefined }, 400, /runnerId/],
    ['a runner of another project', { runnerId: 'RNR-2' }, 404, /Runner not found/],
    ['an unknown runner', { runnerId: 'RNR-77' }, 404, /Runner not found/],
    ['neither url nor environment', { url: undefined }, 400, /url or environmentId/],
    ['both url and environment', { environmentId: STAGING }, 400, /either/],
    ['a url that is not http', { url: 'ftp://x' }, 400, /http/],
    ['a bad test case id', { testCaseId: 'X-1' }, 400, /testCaseId/],
    ['an unknown test case', { testCaseId: 'TC-99' }, 404, /TC-99/],
    ['no application', { application: '' }, 400, /application/],
    ['another application than the stored test', { application: 'other' }, 400, /login-fixture/],
    ['insertAfter past the end', { insertAfter: 6 }, 400, /insertAfter/],
    ['insertAfter negative', { insertAfter: -1 }, 400, /insertAfter/],
    ['replayed steps needing data that was not sent', { insertAfter: 2, data: [] }, 400, /data\.email/],
    ['bad data', { data: { email: 'x' } }, 400, /data/]
  ])('%s is refused', async (_label, patch, status, message) => {
    const { app, jobs } = await buildApp();
    const body = { ...BODY, ...patch };
    for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
    const resp = await start(app, body);
    expect(resp.status).toBe(status);
    expect(resp.body.error).toMatch(message);
    expect(jobs.docs).toHaveLength(0);
  });

  test('a runner that is not online, or not seen for 2 minutes, is 409', async () => {
    const offline = await buildApp({ runnerStatus: 'offline' });
    expect((await start(offline.app, BODY)).status).toBe(409);
    const quiet = await buildApp({ runnerSeen: new Date(NOW.getTime() - 3 * 60 * 1000) });
    const resp = await start(quiet.app, BODY);
    expect(resp.status).toBe(409);
    expect(resp.body.error).toMatch(/Asha's laptop is not online/);
  });

  test('only your own local runner can record: not a colleague\u2019s laptop, not a self-hosted runner (review I3)', async () => {
    const colleague = await buildApp({ runnerOwner: 'someone-else' });
    const r1 = await start(colleague.app, BODY);
    expect(r1.status).toBe(403);
    expect(r1.body.error).toMatch(/your own/);
    const pool = await buildApp({ runnerKind: 'self-hosted' });
    const r2 = await start(pool.app, BODY);
    expect(r2.status).toBe(400);
    expect(r2.body.error).toMatch(/local/);
  });

  test('objectRepo unreachable is 502 and queues nothing', async () => {
    const { app, jobs } = await buildApp({ clients: fakeClients({ down: 'objectRepoService' }) });
    expect((await start(app, BODY)).status).toBe(502);
    expect(jobs.docs).toHaveLength(0);
  });

  test('a viewer cannot record', async () => {
    const { app } = await buildApp({ role: 'viewer' });
    expect((await start(app, BODY)).status).toBe(403);
  });
});

describe('resuming after a step group (AD-05)', () => {
  test('the steps replayed first are the expanded ones; the stored spec keeps its useGroup for the merge', async () => {
    const withGroup = { ...loginSpec(), steps: [{ useGroup: { group: 'SS-4', with: [{ name: 'user', value: '${data.email}' }] } }, { click: { element: 'Login.SignIn' } }] };
    const group = { spec: 'srckube/v1', group: 'SS-4', application: 'login-fixture', params: ['user'], steps: [{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: '${params.user}' } }] };
    const { app, jobs } = await buildApp({ clients: fakeClients({ versions: { 'TC-1': { 2: withGroup } }, groups: { 'SS-4': group } }) });
    const resp = await start(app, { ...BODY, insertAfter: 1 });
    expect(resp.status).toBe(201);
    expect(jobs.docs[0].spec.steps[0]).toEqual(withGroup.steps[0]);
    expect(jobs.docs[0].record.replaySteps).toEqual([{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: '${data.email}' } }]);
  });
});

describe('GET /recordings/:jobId and stop', () => {
  test('reads a record job of the project, with its lines and recording', async () => {
    const { app, jobs } = await buildApp();
    await start(app, BODY);
    jobs.docs[0].recordedLines = ['1. Open x'];
    const resp = await request(app).get('/api/v1/recordings/JOB-1');
    expect(resp.status).toBe(200);
    expect(resp.body.data).toMatchObject({ jobId: 'JOB-1', kind: 'record', recordedLines: ['1. Open x'] });
  });

  test('a run job, another project’s job or a bad id is 404', async () => {
    const { app, jobs } = await buildApp();
    await jobs.create({ id: 50, jobId: 'JOB-50', projectId: 7, spec: loginSpec(), queuedAt: NOW });
    await jobs.create({ id: 51, jobId: 'JOB-51', projectId: 8, kind: 'record', targetRunnerId: 'RNR-2', spec: loginSpec(), queuedAt: NOW });
    expect((await request(app).get('/api/v1/recordings/JOB-50')).status).toBe(404);
    expect((await request(app).get('/api/v1/recordings/JOB-51')).status).toBe(404);
    expect((await request(app).get('/api/v1/recordings/nope')).status).toBe(404);
  });

  test('stop asks a running recorder to finish and keep what it recorded', async () => {
    const { app, jobs } = await buildApp();
    await start(app, BODY);
    jobs.docs[0].status = 'running';
    const resp = await request(app).post('/api/v1/recordings/JOB-1/stop').send({});
    expect(resp.status).toBe(200);
    expect(jobs.docs[0].stopRequested).toBe(true);
  });

  test('stopping a recording nobody has started yet cancels it', async () => {
    const { app, jobs } = await buildApp();
    await start(app, BODY);
    await request(app).post('/api/v1/recordings/JOB-1/stop').send({});
    expect(jobs.docs[0].status).toBe('cancelled');
  });

  test('stopping a finished recording is 409', async () => {
    const { app, jobs } = await buildApp();
    await start(app, BODY);
    jobs.docs[0].status = 'passed';
    expect((await request(app).post('/api/v1/recordings/JOB-1/stop').send({})).status).toBe(409);
  });
});
