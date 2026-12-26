// Automated test versions (AD-01, AD-11, AD-12 save-time, OR-03 where-used),
// through Express with the real spec validator, the real model validation
// and the real service-core error handler. Stand-ins: auth stubs that record
// their order, an in-memory store of real mongoose documents, an audit
// recorder, and fake clients for testRepoService and objectRepo. The live
// suite (../tests.api.test.js) covers the real stack.

const express = require('express');
const request = require('supertest');
const { errorHandler } = require('@srckube/service-core');
const TestVersion = require('../../models/testVersion');
const { createTestsRouter } = require('../../routes/tests');
const { DownstreamError } = require('../../lib/clients');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');
const { stubAuth } = require('../../../shared/test-utils/stubAuth');

const UNIQUE = [['projectId', 'testCaseId', 'version']];
const BASE = '/api/v1/automation/tests';

const loginSpec = (over = {}) => ({
  spec: 'srckube/v1',
  testCase: 'TC-1',
  application: 'web-shop',
  steps: [
    { open: { url: '${env.baseUrl}/login' } },
    { fill: { element: 'Login.Email', value: '${data.email}' } },
    { click: { element: 'Login.SignIn' } },
    { expect: { element: 'Home.Banner', contains: 'Welcome' } }
  ],
  ...over
});

function fakeClients({ cases = { 'TC-1': 3, 'TC-2': 1 }, known = ['Login.Email', 'Login.SignIn', 'Home.Banner'], testRepoDown = false, objectRepoDown = false } = {}) {
  const calls = [];
  return {
    calls,
    async getTestCase(req, testCaseId) {
      calls.push(['getTestCase', req.projectScope.projectId, testCaseId]);
      if (testRepoDown) throw new DownstreamError('testRepoService', 502);
      return cases[testCaseId] === undefined ? null : { version: cases[testCaseId] };
    },
    async resolveElements(req, application, names) {
      calls.push(['resolveElements', application, names]);
      if (objectRepoDown) throw new DownstreamError('objectRepoService', 502);
      return { elements: names.filter((n) => known.includes(n)).map((name) => ({ name, locators: [] })), missing: names.filter((n) => !known.includes(n)) };
    }
  };
}

function buildApp({ projectId = 7, role = 'admin', store = memoryStore(TestVersion, { unique: UNIQUE }), clients = fakeClients(), legacy } = {}) {
  const auth = stubAuth({ projectId, role });
  const audits = [];
  const router = createTestsRouter({ ...auth, TestVersion: store, clients, auditFn: async (req, d) => void audits.push(d) });
  const app = express();
  app.use(express.json());
  app.use(BASE, router);
  // Stands in for the legacy Gherkin router mounted after it in server.js.
  if (legacy) app.use('/api/v1/automation', legacy);
  app.use(errorHandler);
  return { app, order: auth.order, audits, store, clients };
}

const save = (app, testCaseId = 'TC-1', body = { spec: loginSpec(), baseVersion: 0 }) =>
  request(app).post(`${BASE}/${testCaseId}/versions`).send(body);

let consoleLog;
beforeAll(() => {
  consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => consoleLog.mockRestore());

describe('route order', () => {
  test('every route runs protect → scope → authorize(action)', async () => {
    const { app, order } = buildApp();
    await save(app);
    await request(app).get(BASE);
    await request(app).get(`${BASE}/usage?application=web-shop&element=Login.Email`);
    await request(app).get(`${BASE}/TC-1`);
    await request(app).get(`${BASE}/TC-1/versions`);
    await request(app).get(`${BASE}/TC-1/versions/1`);
    expect(order).toEqual([
      'protect', 'scope', 'authorize:author_automation',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:read'
    ]);
  });

  test('a viewer can read but not save', async () => {
    const { app, store } = buildApp({ role: 'viewer' });
    expect((await save(app)).status).toBe(403);
    expect(store.docs).toHaveLength(0);
    expect((await request(app).get(BASE)).status).toBe(200);
  });

  test('a contributor can save: saving needs author_automation (AM-06)', async () => {
    const { app, store } = buildApp({ role: 'contributor' });
    expect((await save(app)).status).toBe(201);
    expect(store.docs).toHaveLength(1);
  });
});

describe('saving', () => {
  test('the first save is version 1, linked to the test case version, and audited', async () => {
    const { app, audits, store } = buildApp();
    const resp = await save(app, 'TC-1', { spec: loginSpec(), baseVersion: 0, projectId: 99, version: 40, createdBy: 'mallory' });
    expect(resp.status).toBe(201);
    expect(resp.body.data).toMatchObject({
      projectId: 7,
      testCaseId: 'TC-1',
      version: 1,
      testCaseVersion: 3,
      application: 'web-shop',
      elementRefs: ['Login.Email', 'Login.SignIn', 'Home.Banner'],
      createdBy: 'user-sub',
      spec: loginSpec()
    });
    expect(resp.body.warnings).toEqual([]);
    expect(store.docs).toHaveLength(1);
    expect(audits).toEqual([expect.objectContaining({ entityType: 'automatedTest', entityId: 'TC-1', action: 'create' })]);
    expect(audits[0].after).toMatchObject({ testCaseId: 'TC-1', version: 1 });
  });

  test('each save from the latest version makes the next version; earlier ones are kept', async () => {
    const { app, store } = buildApp();
    await save(app);
    const second = await save(app, 'TC-1', { spec: loginSpec({ steps: loginSpec().steps.slice(0, 2) }), baseVersion: 1 });
    expect(second.status).toBe(201);
    expect(second.body.data.version).toBe(2);
    expect(store.docs.map((d) => d.version)).toEqual([1, 2]);
    expect(store.docs[0].spec.steps).toHaveLength(4);
  });

  test('a save from an older version is 409 and stores nothing', async () => {
    const { app, store } = buildApp();
    await save(app);
    await save(app, 'TC-1', { spec: loginSpec(), baseVersion: 1 });
    const stale = await save(app, 'TC-1', { spec: loginSpec(), baseVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe('TC-1 was changed by someone else (now version 2); reload it');
    expect(store.docs).toHaveLength(2);
  });

  test('a first save onto a test that already has versions is 409', async () => {
    const { app } = buildApp();
    await save(app);
    expect((await save(app)).status).toBe(409);
  });

  test('two saves racing from the same version: exactly one is stored', async () => {
    const { app, store } = buildApp();
    await save(app);
    const [a, b] = await Promise.all([
      save(app, 'TC-1', { spec: loginSpec(), baseVersion: 1 }),
      save(app, 'TC-1', { spec: loginSpec(), baseVersion: 1 })
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(store.docs.map((d) => d.version)).toEqual([1, 2]);
  });

  test.each([
    ['missing', undefined],
    ['negative', -1],
    ['not a whole number', 1.5],
    ['text', '0']
  ])('a baseVersion that is %s is 400', async (_label, baseVersion) => {
    const { app } = buildApp();
    const resp = await save(app, 'TC-1', { spec: loginSpec(), baseVersion });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(/baseVersion/);
  });

  test('an invalid spec is 400 with field errors', async () => {
    const { app, store } = buildApp();
    const resp = await save(app, 'TC-1', { spec: loginSpec({ steps: [{ fill: { element: 'no-dot', value: 'x' } }] }), baseVersion: 0 });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('The test is not a valid srckube/v1 spec');
    expect(resp.body.errors[0].path).toMatch(/steps\[0\]/);
    expect(store.docs).toHaveLength(0);
  });

  test('a spec for another test case than the path is 400', async () => {
    const { app } = buildApp();
    const resp = await save(app, 'TC-2', { spec: loginSpec(), baseVersion: 0 });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toBe('The spec is for TC-1, not TC-2');
  });

  test('a malformed test case id is 404 and asks testRepoService nothing', async () => {
    const { app, clients } = buildApp();
    expect((await save(app, 'TC-x')).status).toBe(404);
    expect(clients.calls).toEqual([]);
  });

  test('a test case testRepoService does not know in this project is 404', async () => {
    const { app, store } = buildApp({ clients: fakeClients({ cases: {} }) });
    const resp = await save(app);
    expect(resp.status).toBe(404);
    expect(resp.body.error).toBe('No test case TC-1 in this project');
    expect(store.docs).toHaveLength(0);
  });

  test('testRepoService unreachable is 502 and stores nothing (AD-01 is a must)', async () => {
    const { app, store } = buildApp({ clients: fakeClients({ testRepoDown: true }) });
    const resp = await save(app);
    expect(resp.status).toBe(502);
    expect(resp.body.error).toBe('Could not reach testRepoService');
    expect(store.docs).toHaveLength(0);
  });

  test('a 403 from testRepoService is passed on', async () => {
    const clients = fakeClients();
    clients.getTestCase = async () => {
      throw new DownstreamError('testRepoService', 403, 'Not a member of this project');
    };
    const { app } = buildApp({ clients });
    const resp = await save(app);
    expect(resp.status).toBe(403);
    expect(resp.body.error).toBe('Not a member of this project');
  });

  test('elements the object repository lacks are warnings, not refusals', async () => {
    const { app, clients } = buildApp({ clients: fakeClients({ known: ['Login.Email'] }) });
    const resp = await save(app);
    expect(resp.status).toBe(201);
    expect(resp.body.warnings).toEqual([
      'Element Login.SignIn is not in the object repository for web-shop yet',
      'Element Home.Banner is not in the object repository for web-shop yet'
    ]);
    expect(clients.calls).toContainEqual(['resolveElements', 'web-shop', ['Login.Email', 'Login.SignIn', 'Home.Banner']]);
  });

  test('objectRepo unreachable still saves, with a warning', async () => {
    const { app, store } = buildApp({ clients: fakeClients({ objectRepoDown: true }) });
    const resp = await save(app);
    expect(resp.status).toBe(201);
    expect(resp.body.warnings).toEqual(['Elements could not be checked']);
    expect(store.docs).toHaveLength(1);
  });

  test('a spec with no elements asks objectRepo nothing', async () => {
    const { app, clients } = buildApp();
    const resp = await save(app, 'TC-1', { spec: loginSpec({ steps: [{ open: { url: 'https://example.com' } }] }), baseVersion: 0 });
    expect(resp.status).toBe(201);
    expect(clients.calls.map((c) => c[0])).toEqual(['getTestCase']);
  });
});

describe('through the real security stack (2026-12-19 owner decisions)', () => {
  // The keywords lost their dots (apiRequest, expectValue), so mongo-sanitize
  // no longer deletes them; and this route alone skips xss-clean, so "<"
  // arrives as typed. The legacy Gherkin route keeps the escaping.
  const { applyStandardSecurity } = require('@srckube/service-core');
  const { TESTS_PATH, XSS_EXEMPT_PATHS } = require('../../routes/tests');

  function realApp() {
    const app = express();
    app.use(express.json());
    applyStandardSecurity(app, { xssExemptPaths: XSS_EXEMPT_PATHS });
    app.use(TESTS_PATH, createTestsRouter({ ...stubAuth(), TestVersion: memoryStore(TestVersion, { unique: UNIQUE }), clients: fakeClients(), auditFn: async () => {} }));
    app.post('/api/v1/automation', (req, res) => res.json(req.body));
    app.use(errorHandler);
    return app;
  }

  test('exempts exactly the tests route', () => {
    expect(TESTS_PATH).toBe(BASE);
    expect(XSS_EXEMPT_PATHS).toEqual(['/api/v1/automation/tests']);
  });

  test('an API step saves and reads back intact', async () => {
    const app = realApp();
    const steps = [
      { apiRequest: { method: 'POST', url: '${env.apiUrl}/orders', headers: { 'X-Trace': 'a.b' }, body: { qty: 2 }, save: { id: '$.id' } } },
      { expectValue: { of: '${vars.id}', notEquals: '' } }
    ];
    const saved = await request(app).post(`${BASE}/TC-1/versions`).send({ spec: loginSpec({ steps }), baseVersion: 0 });
    expect(saved.status).toBe(201);
    const read = await request(app).get(`${BASE}/TC-1`);
    expect(read.body.data.spec.steps).toEqual(steps);
  });

  test('a step value holding "<" saves and reads back unchanged, with no warning', async () => {
    const app = realApp();
    const steps = [...loginSpec().steps.slice(0, 3), { expect: { element: 'Home.Banner', contains: 'Total < 10 & "ok"' } }];
    const saved = await request(app).post(`${BASE}/TC-1/versions`).send({ spec: loginSpec({ steps }), baseVersion: 0 });
    expect(saved.status).toBe(201);
    expect(saved.body.warnings).toEqual([]);
    const read = await request(app).get(`${BASE}/TC-1`);
    expect(read.body.data.spec.steps[3].expect.contains).toBe('Total < 10 & "ok"');
  });

  test('the legacy /api/v1/automation route still escapes "<"', async () => {
    const resp = await request(realApp()).post('/api/v1/automation').send({ feature: 'a<b' });
    expect(resp.body).toEqual({ feature: 'a&lt;b' });
  });

  test('an empty step is an ordinary schema error now', async () => {
    const resp = await request(realApp()).post(`${BASE}/TC-1/versions`).send({ spec: loginSpec({ steps: [{}] }), baseVersion: 0 });
    expect(resp.status).toBe(400);
    expect(JSON.stringify(resp.body)).not.toMatch(/arrived empty/);
  });
});

describe('unmatched methods stop here (review fix)', () => {
  test.each([
    ['put', BASE],
    ['delete', `${BASE}/TC-1`],
    ['patch', `${BASE}/TC-1/versions`]
  ])('%s %s is 404 from this router and never reaches the legacy one', async (method, url) => {
    let reachedLegacy = false;
    const { app } = buildApp({ legacy: (req, res) => { reachedLegacy = true; res.status(200).json({ legacy: true }); } });
    const resp = await request(app)[method](url);
    expect(resp.status).toBe(404);
    expect(reachedLegacy).toBe(false);
  });
});

describe('reading', () => {
  async function seeded() {
    const store = memoryStore(TestVersion, { unique: UNIQUE });
    const other = buildApp({ projectId: 8, store });
    await save(other.app, 'TC-2', { spec: loginSpec({ testCase: 'TC-2' }), baseVersion: 0 });
    const mine = buildApp({ store });
    await save(mine.app);
    await save(mine.app, 'TC-1', { spec: loginSpec({ steps: loginSpec().steps.slice(0, 2) }), baseVersion: 1 });
    return mine;
  }

  test('GET /:testCaseId is the latest version with its spec', async () => {
    const { app } = await seeded();
    const resp = await request(app).get(`${BASE}/TC-1`);
    expect(resp.status).toBe(200);
    expect(resp.body.data).toMatchObject({ testCaseId: 'TC-1', version: 2 });
    expect(resp.body.data.spec.steps).toHaveLength(2);
  });

  test('another project test and a malformed id are 404', async () => {
    const { app } = await seeded();
    const resp = await request(app).get(`${BASE}/TC-2`);
    expect(resp.status).toBe(404);
    expect(resp.body.error).toBe('TC-2 has no automated test');
    expect((await request(app).get(`${BASE}/nope`)).status).toBe(404);
  });

  test('versions list newest first, without specs', async () => {
    const { app } = await seeded();
    const resp = await request(app).get(`${BASE}/TC-1/versions`);
    expect(resp.status).toBe(200);
    expect(resp.body.data.map((v) => v.version)).toEqual([2, 1]);
    expect(resp.body.data[0].spec).toBeUndefined();
    expect(resp.body.data[0]).toMatchObject({ testCaseVersion: 3, createdBy: 'user-sub' });
    expect((await request(app).get(`${BASE}/TC-2/versions`)).body.data).toEqual([]);
  });

  test('one version by number, with its spec; an unknown number is 404', async () => {
    const { app } = await seeded();
    const v1 = await request(app).get(`${BASE}/TC-1/versions/1`);
    expect(v1.body.data.spec.steps).toHaveLength(4);
    const v9 = await request(app).get(`${BASE}/TC-1/versions/9`);
    expect(v9.status).toBe(404);
    expect(v9.body.error).toBe('TC-1 has no version 9');
    expect((await request(app).get(`${BASE}/TC-1/versions/x`)).status).toBe(404);
  });

  test('GET / lists the latest version of each test in the project, without specs', async () => {
    const { app } = await seeded();
    await save(app, 'TC-2', { spec: loginSpec({ testCase: 'TC-2' }), baseVersion: 0 });
    const resp = await request(app).get(BASE);
    expect(resp.status).toBe(200);
    expect(resp.body.data.map((t) => [t.testCaseId, t.version])).toEqual([['TC-1', 2], ['TC-2', 1]]);
    expect(resp.body.data[0].spec).toBeUndefined();
  });
});

describe('where used (OR-03)', () => {
  test('lists the test cases whose latest version uses the element', async () => {
    const { app } = buildApp();
    await save(app);
    await save(app, 'TC-2', { spec: loginSpec({ testCase: 'TC-2' }), baseVersion: 0 });
    const resp = await request(app).get(`${BASE}/usage?application=web-shop&element=Home.Banner`);
    expect(resp.status).toBe(200);
    expect(resp.body.data.map((r) => [r.testCaseId, r.version])).toEqual([['TC-1', 1], ['TC-2', 1]]);
  });

  test('a test whose latest version dropped the element is no longer listed', async () => {
    const { app } = buildApp();
    await save(app);
    await save(app, 'TC-1', { spec: loginSpec({ steps: loginSpec().steps.slice(0, 2) }), baseVersion: 1 });
    const resp = await request(app).get(`${BASE}/usage?application=web-shop&element=Home.Banner`);
    expect(resp.body.data).toEqual([]);
    const still = await request(app).get(`${BASE}/usage?application=web-shop&element=Login.Email`);
    expect(still.body.data.map((r) => [r.testCaseId, r.version])).toEqual([['TC-1', 2]]);
  });

  test('the same element name in another application or project does not count', async () => {
    const store = memoryStore(TestVersion, { unique: UNIQUE });
    await save(buildApp({ projectId: 8, store }).app);
    const { app } = buildApp({ store });
    await save(app, 'TC-2', { spec: loginSpec({ testCase: 'TC-2', application: 'back-office' }), baseVersion: 0 });
    const resp = await request(app).get(`${BASE}/usage?application=web-shop&element=Home.Banner`);
    expect(resp.body.data).toEqual([]);
  });

  test('application and element are required', async () => {
    const { app } = buildApp();
    expect((await request(app).get(`${BASE}/usage?element=Home.Banner`)).status).toBe(400);
    expect((await request(app).get(`${BASE}/usage?application=web-shop`)).status).toBe(400);
  });

  test('each row carries the steps of the latest version that name the element', async () => {
    const { app } = buildApp();
    const steps = [...loginSpec().steps, { click: { element: 'Login.SignIn' } }];
    await save(app, 'TC-1', { spec: loginSpec({ steps }), baseVersion: 0 });
    const resp = await request(app).get(`${BASE}/usage?application=web-shop&element=Login.SignIn`);
    expect(resp.body.data).toEqual([
      { testCaseId: 'TC-1', version: 1, steps: [{ index: 2, step: { click: { element: 'Login.SignIn' } } }, { index: 4, step: { click: { element: 'Login.SignIn' } } }] }
    ]);
  });
  test('looks up a fixed number of times however many tests use the element (review I2)', async () => {
    const store = memoryStore(TestVersion, { unique: UNIQUE });
    const cases = Object.fromEntries(Array.from({ length: 6 }, (_v, i) => [`TC-${i + 1}`, 1]));
    const { app } = buildApp({ store, clients: fakeClients({ cases }) });
    for (let i = 1; i <= 6; i += 1) await save(app, `TC-${i}`, { spec: loginSpec({ testCase: `TC-${i}` }), baseVersion: 0 });
    await save(app, 'TC-6', { spec: loginSpec({ testCase: 'TC-6', steps: loginSpec().steps.slice(0, 2) }), baseVersion: 1 });
    const calls = { find: 0, findOne: 0 };
    const counted = new Proxy(store, {
      get(target, prop) {
        if (prop === 'find' || prop === 'findOne') calls[prop] += 1;
        const v = target[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      }
    });
    const { app: reading } = buildApp({ store: counted });
    const resp = await request(reading).get(`${BASE}/usage?application=web-shop&element=Home.Banner`);
    expect(resp.body.data.map((r) => [r.testCaseId, r.version])).toEqual([['TC-1', 1], ['TC-2', 1], ['TC-3', 1], ['TC-4', 1], ['TC-5', 1]]);
    expect(resp.body.data[4].steps).toEqual([{ index: 3, step: loginSpec().steps[3] }]);
    expect(calls.findOne).toBe(0);
    expect(calls.find).toBeLessThanOrEqual(3);
  });
});

describe('usage counts (OR-03)', () => {
  test('counts the tests whose latest version uses each element of the application', async () => {
    const { app } = buildApp();
    await save(app);
    await save(app, 'TC-2', { spec: loginSpec({ testCase: 'TC-2' }), baseVersion: 0 });
    await save(app, 'TC-2', { spec: loginSpec({ testCase: 'TC-2', steps: loginSpec().steps.slice(0, 2) }), baseVersion: 1 });
    const resp = await request(app).get(`${BASE}/usage/counts?application=web-shop`);
    expect(resp.status).toBe(200);
    expect(resp.body.data).toEqual([
      { element: 'Home.Banner', tests: 1 },
      { element: 'Login.Email', tests: 2 },
      { element: 'Login.SignIn', tests: 1 }
    ]);
  });

  test('a test whose latest version moved to another application, or another project, does not count', async () => {
    const store = memoryStore(TestVersion, { unique: UNIQUE });
    await save(buildApp({ projectId: 8, store }).app);
    const { app } = buildApp({ store });
    await save(app, 'TC-2', { spec: loginSpec({ testCase: 'TC-2' }), baseVersion: 0 });
    await save(app, 'TC-2', { spec: loginSpec({ testCase: 'TC-2', application: 'back-office' }), baseVersion: 1 });
    const resp = await request(app).get(`${BASE}/usage/counts?application=web-shop`);
    expect(resp.body.data).toEqual([]);
    const other = await request(app).get(`${BASE}/usage/counts?application=back-office`);
    expect(other.body.data.map((r) => r.element)).toEqual(['Home.Banner', 'Login.Email', 'Login.SignIn']);
  });

  test('application is required', async () => {
    const { app } = buildApp();
    expect((await request(app).get(`${BASE}/usage/counts`)).status).toBe(400);
  });

  test('needs read, and is not taken for a test case id', async () => {
    const { app, order } = buildApp({ role: 'viewer' });
    const resp = await request(app).get(`${BASE}/usage/counts?application=web-shop`);
    expect(resp.status).toBe(200);
    expect(order).toEqual(['protect', 'scope', 'authorize:read']);
  });
});
