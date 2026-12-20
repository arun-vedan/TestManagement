// Element routes (OR-01, OR-02), through Express with the real model
// validation and the real service-core error handler. Stand-ins: auth stubs
// that record their order, an in-memory store of real mongoose documents, and
// an audit recorder. The live suite (../elements.api.test.js) covers the stack.

const express = require('express');
const request = require('supertest');
const { errorHandler } = require('@srckube/service-core');
const Element = require('../../models/element');
const { createElementsRouter } = require('../../routes/elements');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');
const { stubAuth } = require('../../../shared/test-utils/stubAuth');

const UNIQUE = [['projectId', 'application', 'page', 'name'], ['projectId', 'elementId']];

function buildApp({ projectId = 7, role = 'admin', store = memoryStore(Element, { unique: UNIQUE }), legacy } = {}) {
  const auth = stubAuth({ projectId, role });
  const audits = [];
  let seq = store.docs.length;
  const router = createElementsRouter({
    ...auth,
    Element: store,
    nextSequence: async () => ++seq,
    auditFn: async (req, details) => void audits.push(details)
  });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/objectrepo/elements', router);
  // Stands in for the legacy router mounted after it in server.js.
  if (legacy) app.use('/api/v1/objectrepo', legacy);
  app.use(errorHandler);
  return { app, order: auth.order, audits, store };
}

const email = (over = {}) => ({
  application: 'web-shop',
  page: 'Login',
  name: 'Email',
  locators: [{ strategy: 'label', value: 'Email' }, { strategy: 'css', value: '#email' }],
  ...over
});
const BASE = '/api/v1/objectrepo/elements';
const create = (app, body = email()) => request(app).post(BASE).send(body);

let consoleLog;
beforeAll(() => {
  consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => consoleLog.mockRestore());

describe('route order', () => {
  test('every route runs protect → scope → authorize(action)', async () => {
    const { app, order } = buildApp();
    await create(app);
    await request(app).get(BASE);
    await request(app).post(`${BASE}/resolve`).send({ application: 'web-shop', names: [] });
    await request(app).get(`${BASE}/EL-1`);
    await request(app).put(`${BASE}/EL-1`).send({ locators: [{ strategy: 'css', value: '#e' }] });
    await request(app).delete(`${BASE}/EL-1`);
    expect(order).toEqual([
      'protect', 'scope', 'authorize:author_automation',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:read',
      'protect', 'scope', 'authorize:author_automation',
      'protect', 'scope', 'authorize:delete'
    ]);
  });

  test('a viewer can read but not create, change or delete', async () => {
    const { app } = buildApp({ role: 'viewer' });
    expect((await create(app)).status).toBe(403);
    expect((await request(app).put(`${BASE}/EL-1`).send({})).status).toBe(403);
    expect((await request(app).delete(`${BASE}/EL-1`)).status).toBe(403);
    expect((await request(app).get(BASE)).status).toBe(200);
  });

  test('a contributor can create and change elements but not delete them (AM-06)', async () => {
    const { app } = buildApp({ role: 'contributor' });
    const made = await create(app);
    expect(made.status).toBe(201);
    const id = made.body.data.elementId;
    expect((await request(app).put(`${BASE}/${id}`).send({ locators: [{ strategy: 'label', value: 'E-mail' }] })).status).toBe(200);
    expect((await request(app).delete(`${BASE}/${id}`)).status).toBe(403);
  });
});

describe('create', () => {
  test('stores the element in the caller project, with an EL id, and audits it', async () => {
    const { app, audits, store } = buildApp();
    const resp = await create(app, { ...email(), projectId: 99, elementId: 'EL-500', createdBy: 'mallory', extra: 'x' });
    expect(resp.status).toBe(201);
    expect(resp.body.data).toMatchObject({
      elementId: 'EL-1',
      projectId: 7,
      application: 'web-shop',
      page: 'Login',
      name: 'Email',
      createdBy: 'user-sub',
      locators: [{ strategy: 'label', value: 'Email' }, { strategy: 'css', value: '#email' }]
    });
    expect(store.docs[0].get('extra')).toBeUndefined();
    expect(audits).toEqual([expect.objectContaining({ entityType: 'element', entityId: 'EL-1', action: 'create' })]);
  });

  test('keeps a locator name for role locators', async () => {
    const { app } = buildApp();
    const resp = await create(app, email({ name: 'SignIn', locators: [{ strategy: 'role', value: 'button', name: 'Sign in' }] }));
    expect(resp.status).toBe(201);
    expect(resp.body.data.locators).toEqual([{ strategy: 'role', value: 'button', name: 'Sign in' }]);
  });

  test.each([
    ['a page with a dot', { page: 'Log.in' }, 'page'],
    ['a name starting with a digit', { name: '1Email' }, 'name'],
    ['no locators', { locators: [] }, 'locators'],
    ['eleven locators', { locators: Array.from({ length: 11 }, (_, i) => ({ strategy: 'css', value: `#e${i}` })) }, 'locators'],
    ['an unknown strategy', { locators: [{ strategy: 'id', value: 'email' }] }, 'strategy'],
    ['an empty locator value', { locators: [{ strategy: 'css', value: '' }] }, 'value'],
    ['an empty application', { application: '' }, 'application'],
    ['an application over 100 characters', { application: 'a'.repeat(101) }, 'application']
  ])('refuses %s with 400', async (_label, over, word) => {
    const { app, store } = buildApp();
    const resp = await create(app, email(over));
    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(new RegExp(word, 'i'));
    expect(store.docs).toHaveLength(0);
  });

  test('a second element with the same application, page and name is 409', async () => {
    const { app } = buildApp();
    await create(app);
    const resp = await create(app);
    expect(resp.status).toBe(409);
    expect(resp.body.error).toBe('Element Login.Email already exists in web-shop');
  });

  test('the same page and name in another application is a different element', async () => {
    const { app } = buildApp();
    await create(app);
    expect((await create(app, email({ application: 'back-office' }))).status).toBe(201);
  });
});

describe('list and read', () => {
  async function seeded() {
    const store = memoryStore(Element, { unique: UNIQUE });
    const other = buildApp({ projectId: 8, store });
    await create(other.app, email({ name: 'Secret' }));
    const mine = buildApp({ store });
    await create(mine.app, email({ page: 'Home', name: 'Banner' }));
    await create(mine.app, email({ application: 'back-office', name: 'User' }));
    await create(mine.app, email());
    return mine;
  }

  test('lists only the project elements, sorted by application, page, name', async () => {
    const { app } = await seeded();
    const resp = await request(app).get(BASE);
    expect(resp.status).toBe(200);
    expect(resp.body.data.map((e) => `${e.application}/${e.page}.${e.name}`)).toEqual([
      'back-office/Login.User',
      'web-shop/Home.Banner',
      'web-shop/Login.Email'
    ]);
  });

  test('filters by application and page', async () => {
    const { app } = await seeded();
    const byApp = await request(app).get(`${BASE}?application=web-shop`);
    expect(byApp.body.data.map((e) => e.name)).toEqual(['Banner', 'Email']);
    const byPage = await request(app).get(`${BASE}?application=web-shop&page=Login`);
    expect(byPage.body.data.map((e) => e.name)).toEqual(['Email']);
  });

  test('reads one element; another project element and a malformed id are 404', async () => {
    const { app } = await seeded();
    expect((await request(app).get(`${BASE}/EL-4`)).body.data.name).toBe('Email');
    expect((await request(app).get(`${BASE}/EL-1`)).status).toBe(404);
    expect((await request(app).get(`${BASE}/nope`)).status).toBe(404);
  });
});

describe('change and delete', () => {
  test('PUT replaces only the locators and audits before and after', async () => {
    const { app, audits } = buildApp();
    await create(app);
    const resp = await request(app)
      .put(`${BASE}/EL-1`)
      .send({ page: 'Other', name: 'Other', locators: [{ strategy: 'testId', value: 'email' }] });
    expect(resp.status).toBe(200);
    expect(resp.body.data).toMatchObject({ page: 'Login', name: 'Email', locators: [{ strategy: 'testId', value: 'email' }] });
    expect(audits[1]).toMatchObject({ entityId: 'EL-1', action: 'update' });
    expect(audits[1].before.locators).toHaveLength(2);
    expect(audits[1].after.locators).toEqual([{ strategy: 'testId', value: 'email' }]);
  });

  test('PUT with bad locators is 400 and changes nothing', async () => {
    const { app, store } = buildApp();
    await create(app);
    const resp = await request(app).put(`${BASE}/EL-1`).send({ locators: [{ strategy: 'nope', value: 'x' }] });
    expect(resp.status).toBe(400);
    expect(store.docs[0].locators).toHaveLength(2);
  });

  test('PUT and DELETE of another project element are 404', async () => {
    const store = memoryStore(Element, { unique: UNIQUE });
    await create(buildApp({ projectId: 8, store }).app);
    const { app } = buildApp({ store });
    expect((await request(app).put(`${BASE}/EL-1`).send({ locators: [{ strategy: 'css', value: '#x' }] })).status).toBe(404);
    expect((await request(app).delete(`${BASE}/EL-1`)).status).toBe(404);
    expect(store.docs).toHaveLength(1);
  });

  test('DELETE removes the element and audits it', async () => {
    const { app, audits, store } = buildApp();
    await create(app);
    const resp = await request(app).delete(`${BASE}/EL-1`);
    expect(resp.status).toBe(200);
    expect(store.docs).toHaveLength(0);
    expect(audits[1]).toMatchObject({ entityId: 'EL-1', action: 'delete' });
  });
});

describe('resolve', () => {
  async function seeded() {
    const store = memoryStore(Element, { unique: UNIQUE });
    await create(buildApp({ projectId: 8, store }).app, email({ page: 'Home', name: 'Banner' }));
    const mine = buildApp({ store });
    await create(mine.app);
    await create(mine.app, email({ application: 'back-office', page: 'Home', name: 'Banner' }));
    return mine;
  }

  test('returns the locators of the names found, in stored order, and lists the rest as missing', async () => {
    const { app } = await seeded();
    const resp = await request(app).post(`${BASE}/resolve`).send({ application: 'web-shop', names: ['Login.Email', 'Home.Banner'] });
    expect(resp.status).toBe(200);
    expect(resp.body.data).toEqual({
      elements: [{ name: 'Login.Email', locators: [{ strategy: 'label', value: 'Email' }, { strategy: 'css', value: '#email' }] }],
      missing: ['Home.Banner']
    });
  });

  test('a malformed name is missing, not an error', async () => {
    const { app } = await seeded();
    const resp = await request(app).post(`${BASE}/resolve`).send({ application: 'web-shop', names: ['NoDot'] });
    expect(resp.body.data).toEqual({ elements: [], missing: ['NoDot'] });
  });

  test.each([
    ['names not a list', { application: 'web-shop', names: 'Login.Email' }],
    ['a name that is not text', { application: 'web-shop', names: [3] }],
    ['no application', { names: ['Login.Email'] }],
    ['more than 500 names', { application: 'web-shop', names: Array.from({ length: 501 }, (_, i) => `P.E${i}`) }]
  ])('refuses %s with 400', async (_label, body) => {
    const { app } = await seeded();
    expect((await request(app).post(`${BASE}/resolve`).send(body)).status).toBe(400);
  });
});

describe('unmatched methods stop here (review fix)', () => {
  test.each([
    ['patch', BASE],
    ['delete', BASE],
    ['patch', `${BASE}/EL-1`],
    ['get', `${BASE}/resolve`]
  ])('%s %s is 404 from this router and never reaches the legacy one', async (method, url) => {
    let reachedLegacy = false;
    const { app } = buildApp({ legacy: (req, res) => { reachedLegacy = true; res.status(200).json({ legacy: true }); } });
    const resp = await request(app)[method](url);
    expect(resp.status).toBe(404);
    expect(reachedLegacy).toBe(false);
  });
});

describe('through the real security stack (2026-12-19 owner decision)', () => {
  // Only the elements route skips xss-clean, so a "<" in a locator arrives
  // as typed. The legacy /api/v1/objectrepo route keeps the escaping.
  const { applyStandardSecurity } = require('@srckube/service-core');
  const { ELEMENTS_PATH, XSS_EXEMPT_PATHS } = require('../../routes/elements');

  function realApp() {
    const store = memoryStore(Element, { unique: UNIQUE });
    let seq = 0;
    const app = express();
    app.use(express.json());
    applyStandardSecurity(app, { xssExemptPaths: XSS_EXEMPT_PATHS });
    app.use(ELEMENTS_PATH, createElementsRouter({ ...stubAuth(), Element: store, nextSequence: async () => ++seq, auditFn: async () => {} }));
    app.post('/api/v1/objectrepo', (req, res) => res.json(req.body));
    app.use(errorHandler);
    return app;
  }

  test('exempts exactly the elements route', () => {
    expect(ELEMENTS_PATH).toBe(BASE);
    expect(XSS_EXEMPT_PATHS).toEqual(['/api/v1/objectrepo/elements']);
  });

  test('an XPath holding "<" saves and reads back unchanged', async () => {
    const app = realApp();
    const locators = [{ strategy: 'xpath', value: '//td[price<10]' }];
    const created = await request(app).post(BASE).send(email({ name: 'CheapRow', locators }));
    expect(created.status).toBe(201);
    const read = await request(app).get(`${BASE}/${created.body.data.elementId}`);
    expect(read.body.data.locators).toEqual(locators);
  });

  test('the legacy /api/v1/objectrepo route still escapes "<"', async () => {
    const resp = await request(realApp()).post('/api/v1/objectrepo').send({ xpath: '//td[price<10]' });
    expect(resp.body).toEqual({ xpath: '//td[price&lt;10]' });
  });
});
