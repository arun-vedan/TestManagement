// Step groups (AD-05): the automation of a shared step, saved as versions under
// /api/v1/automation/tests/groups/:sharedStepId (inside the tests router, so the
// route keeps its "<" exemption and catch-all). Real validator, real models in
// an in-memory store, stub auth, fake testRepo/objectRepo clients.

const express = require('express');
const request = require('supertest');
const { errorHandler } = require('@srckube/service-core');
const TestVersion = require('../../models/testVersion');
const GroupVersion = require('../../models/groupVersion');
const { createTestsRouter } = require('../../routes/tests');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');
const { stubAuth } = require('../../../shared/test-utils/stubAuth');

const BASE = '/api/v1/automation/tests';
const group = (over = {}) => ({
  spec: 'srckube/v1',
  group: 'SS-4',
  application: 'web-shop',
  params: ['user'],
  steps: [{ fill: { element: 'Login.Email', value: '${params.user}' } }, { click: { element: 'Login.SignIn' } }],
  ...over
});

function fakeClients({ sharedSteps = ['SS-4', 'SS-5'], known = ['Login.Email'] } = {}) {
  return {
    async getTestCase(req, id) {
      return id === 'TC-1' ? { version: 1 } : null;
    },
    async getSharedStep(req, id) {
      return sharedSteps.includes(id) ? { title: id === 'SS-4' ? 'Log in as admin' : 'Other' } : null;
    },
    async resolveElements(req, application, names) {
      return { elements: names.filter((n) => known.includes(n)).map((name) => ({ name, locators: [] })), missing: names.filter((n) => !known.includes(n)) };
    }
  };
}

function buildApp({ projectId = 7, role = 'contributor', groups = memoryStore(GroupVersion, { unique: [['projectId', 'sharedStepId', 'version']] }), clients = fakeClients() } = {}) {
  const auth = stubAuth({ projectId, role });
  const audits = [];
  const app = express();
  app.use(express.json());
  app.use(BASE, createTestsRouter({ ...auth, TestVersion: memoryStore(TestVersion), GroupVersion: groups, clients, auditFn: async (req, d) => void audits.push(d) }));
  app.use(errorHandler);
  return { app, order: auth.order, audits, groups };
}

const save = (app, id = 'SS-4', body = { group: group(), baseVersion: 0 }) => request(app).post(`${BASE}/groups/${id}/versions`).send(body);

let consoleLog;
beforeAll(() => {
  consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => consoleLog.mockRestore());

describe('step groups (AD-05)', () => {
  test('saves version 1 of a shared step’s automated steps, with element warnings, audited, needing author_automation', async () => {
    const { app, order, audits } = buildApp();
    const resp = await save(app);
    expect(resp.status).toBe(201);
    expect(order).toEqual(['protect', 'scope', 'authorize:author_automation']);
    expect(resp.body.data).toMatchObject({ sharedStepId: 'SS-4', version: 1, application: 'web-shop', params: ['user'], title: 'Log in as admin' });
    expect(resp.body.warnings).toEqual(['Element Login.SignIn is not in the object repository for web-shop yet']);
    expect(audits[0]).toMatchObject({ entityType: 'stepGroup', entityId: 'SS-4', action: 'create' });
  });

  test('reads the latest with its steps, any version, and the list of groups', async () => {
    const { app } = buildApp();
    await save(app);
    await save(app, 'SS-4', { group: group({ params: [], steps: [{ click: { element: 'Login.SignIn' } }] }), baseVersion: 1 });
    await save(app, 'SS-5', { group: group({ group: 'SS-5', params: [] , steps: [{ click: { element: 'Login.Email' } }] }), baseVersion: 0 });
    const latest = await request(app).get(`${BASE}/groups/SS-4`);
    expect(latest.status).toBe(200);
    expect(latest.body.data).toMatchObject({ sharedStepId: 'SS-4', version: 2, group: { group: 'SS-4', params: [] } });
    const v1 = await request(app).get(`${BASE}/groups/SS-4/versions/1`);
    expect(v1.body.data.group.params).toEqual(['user']);
    const versions = await request(app).get(`${BASE}/groups/SS-4/versions`);
    expect(versions.body.data.map((v) => v.version)).toEqual([2, 1]);
    const list = await request(app).get(`${BASE}/groups`);
    expect(list.body.data.map((g) => [g.sharedStepId, g.version, g.title])).toEqual([['SS-4', 2, 'Log in as admin'], ['SS-5', 1, 'Other']]);
  });

  test('a stale save is 409; an invalid group is 400 with field errors; a group for another id is 400', async () => {
    const { app } = buildApp();
    await save(app);
    expect((await save(app)).status).toBe(409);
    const bad = await save(app, 'SS-4', { group: group({ params: [] }), baseVersion: 1 });
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0]).toMatchObject({ path: 'steps[0].fill.value' });
    expect((await save(app, 'SS-5', { group: group(), baseVersion: 0 })).status).toBe(400);
  });

  test('an unknown shared step is 404; an unknown group reads as 404; a viewer cannot save', async () => {
    const { app } = buildApp();
    expect((await save(app, 'SS-9', { group: group({ group: 'SS-9' }), baseVersion: 0 })).status).toBe(404);
    expect((await request(app).get(`${BASE}/groups/SS-4`)).status).toBe(404);
    expect((await request(app).get(`${BASE}/groups/nope`)).status).toBe(404);
    const viewer = buildApp({ role: 'viewer' });
    expect((await save(viewer.app)).status).toBe(403);
  });

  test('another project sees none of this project’s groups', async () => {
    const groups = memoryStore(GroupVersion, { unique: [['projectId', 'sharedStepId', 'version']] });
    await save(buildApp({ projectId: 8, groups }).app);
    const { app } = buildApp({ groups });
    expect((await request(app).get(`${BASE}/groups/SS-4`)).status).toBe(404);
    expect((await request(app).get(`${BASE}/groups`)).body.data).toEqual([]);
  });

  test('a test using a group that has no automated steps yet saves with a warning', async () => {
    const { app } = buildApp();
    const spec = { spec: 'srckube/v1', testCase: 'TC-1', application: 'web-shop', steps: [{ useGroup: { group: 'SS-5' } }] };
    const resp = await request(app).post(`${BASE}/TC-1/versions`).send({ spec, baseVersion: 0 });
    expect(resp.status).toBe(201);
    expect(resp.body.warnings).toEqual(['Step group SS-5 has no automated steps yet']);
  });

  test('a group whose shared step was deleted no longer reads, so tests stop expanding it (review I3)', async () => {
    const steps = ['SS-4', 'SS-5'];
    const { app } = buildApp({ clients: fakeClients({ sharedSteps: steps }) });
    await save(app);
    steps.splice(0, 1);
    const resp = await request(app).get(`${BASE}/groups/SS-4`);
    expect(resp.status).toBe(404);
    expect(resp.body.error).toMatch(/SS-4 was deleted/);
  });

  test('a group that uses itself is refused at save (review minor)', async () => {
    const { app } = buildApp();
    const resp = await save(app, 'SS-4', { group: group({ steps: [{ useGroup: { group: 'SS-4' } }] }), baseVersion: 0 });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(/cannot use itself/);
  });
});

