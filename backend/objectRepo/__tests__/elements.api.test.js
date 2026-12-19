const axios = require('axios');
const { getServiceToken } = require('../../shared/test-utils/getServiceToken');
const { PROJECT_ID_HEADER } = require('@srckube/service-core');

// Black-box tests of the object repository's elements through Kong (GR-6,
// OR-01, OR-02). Tenant isolation is in tenantIsolation.test.js, section 1b.

const SCOPE = { [PROJECT_ID_HEADER]: '1' };
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const client = axios.create({ baseURL: BASE_URL, validateStatus: () => true });
const APP = 'live-elements-' + Date.now();
const BASE = '/api/v1/objectrepo/elements';

describe('objectRepo elements (live)', () => {
  let token;
  const auth = () => ({ headers: { Authorization: `Bearer ${token}`, ...SCOPE } });
  const created = [];
  const body = (over = {}) => ({ application: APP, page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }], ...over });

  beforeAll(async () => {
    token = await getServiceToken();
  });

  afterAll(async () => {
    for (const id of created) await client.delete(`${BASE}/${id}`, auth());
  });

  it.each([
    ['get', BASE],
    ['post', BASE],
    ['post', `${BASE}/resolve`],
    ['put', `${BASE}/EL-1`]
  ])('%s %s is refused at Kong without a JWT', async (method, url) => {
    const resp = await client.request({ method, url });
    expect(resp.status).toBe(401);
  });

  it('creates, lists, resolves, changes and deletes an element', async () => {
    const resp = await client.post(BASE, body(), auth());
    expect(resp.status).toBe(201);
    const el = resp.data.data;
    created.push(el.elementId);
    expect(el).toMatchObject({ projectId: 1, application: APP, page: 'Login', name: 'Email' });
    expect(el.elementId).toMatch(/^EL-[0-9]+$/);

    expect((await client.post(BASE, body(), auth())).status).toBe(409);

    const list = await client.get(`${BASE}?application=${APP}`, auth());
    expect(list.data.data.map((e) => e.elementId)).toEqual([el.elementId]);

    const resolved = await client.post(`${BASE}/resolve`, { application: APP, names: ['Login.Email', 'Home.Banner'] }, auth());
    expect(resolved.status).toBe(200);
    expect(resolved.data.data).toEqual({ elements: [{ name: 'Login.Email', locators: [{ strategy: 'label', value: 'Email' }] }], missing: ['Home.Banner'] });

    const changed = await client.put(`${BASE}/${el.elementId}`, { locators: [{ strategy: 'testId', value: 'email' }, { strategy: 'css', value: '#email' }] }, auth());
    expect(changed.status).toBe(200);
    expect(changed.data.data.locators).toEqual([{ strategy: 'testId', value: 'email' }, { strategy: 'css', value: '#email' }]);

    expect((await client.delete(`${BASE}/${el.elementId}`, auth())).status).toBe(200);
    expect((await client.get(`${BASE}/${el.elementId}`, auth())).status).toBe(404);
    created.pop();
  });

  it('keeps a role locator name and an XPath with a quote', async () => {
    const resp = await client.post(BASE, body({ name: 'SignIn', locators: [{ strategy: 'role', value: 'button', name: 'Sign in' }, { strategy: 'xpath', value: "//button[@type='submit']" }] }), auth());
    expect(resp.status).toBe(201);
    created.push(resp.data.data.elementId);
    expect(resp.data.data.locators).toEqual([{ strategy: 'role', value: 'button', name: 'Sign in' }, { strategy: 'xpath', value: "//button[@type='submit']" }]);
  });

  // 2026-12-19 owner decision: only the elements route skips xss-clean.
  it('an XPath holding "<" is stored as typed', async () => {
    const locators = [{ strategy: 'xpath', value: '//td[price<10]' }];
    const resp = await client.post(BASE, body({ name: 'CheapRow', locators }), auth());
    expect(resp.status).toBe(201);
    created.push(resp.data.data.elementId);
    const read = await client.get(`${BASE}/${resp.data.data.elementId}`, auth());
    expect(read.data.data.locators).toEqual(locators);
  });

  it('the legacy /api/v1/objectrepo route still escapes "<"', async () => {
    const resp = await client.post('/api/v1/objectrepo', { objectName: 'live-xss-check', primaryProperty: '//td[price<10]' }, auth());
    expect(resp.status).toBe(201);
    await client.delete(`/api/v1/objectrepo/${resp.data.data._id}`, auth());
    expect(resp.data.data.primaryProperty).toBe('//td[price&lt;10]');
  });

  it('the legacy object repository routes still answer', async () => {
    const resp = await client.get('/api/v1/objectrepo', auth());
    expect(resp.status).toBe(200);
    expect(resp.data.success).toBe(true);
  });
});
