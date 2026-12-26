const axios = require('axios');
const { getServiceToken } = require('../../shared/test-utils/getServiceToken');
const { PROJECT_ID_HEADER } = require('@srckube/service-core');

// Black-box tests of automated test versions through Kong, on real Mongo, with
// the real testRepoService and objectRepo behind them (GR-6, AD-01, AD-11,
// AD-12, OR-03). Tenant isolation is in tenantIsolation.test.js, section 1b.

const SCOPE = { [PROJECT_ID_HEADER]: '1' };
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const client = axios.create({ baseURL: BASE_URL, validateStatus: () => true });
const APP = 'live-tests-' + Date.now();

describe('automationService tests (live)', () => {
  let token;
  let testCaseId;
  let testCaseMongoId;
  let elementId;
  const auth = () => ({ headers: { Authorization: `Bearer ${token}`, ...SCOPE } });
  const spec = (steps) => ({ spec: 'srckube/v1', testCase: testCaseId, application: APP, steps });
  const steps = [
    { open: { url: '${env.baseUrl}/login' } },
    { fill: { element: 'Login.Email', value: '${data.email}' } },
    { expect: { element: 'Home.Banner', contains: 'Welcome' } }
  ];

  beforeAll(async () => {
    token = await getServiceToken();
    const tc = await client.post('/api/v1/testrepo', { TestCaseSummary: 'AD-01 live automated test', TestCaseDescription: 'x' }, auth());
    expect(tc.status).toBe(201);
    testCaseId = tc.data.data.TestCaseId;
    testCaseMongoId = tc.data.data._id;
    const el = await client.post('/api/v1/objectrepo/elements', { application: APP, page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }] }, auth());
    expect(el.status).toBe(201);
    elementId = el.data.data.elementId;
  });

  afterAll(async () => {
    await client.delete(`/api/v1/objectrepo/elements/${elementId}`, auth());
    await client.delete(`/api/v1/testrepo/${testCaseMongoId}`, auth());
  });

  it.each([
    ['get', '/api/v1/automation/tests'],
    ['get', '/api/v1/automation/tests/TC-1'],
    ['post', '/api/v1/automation/tests/TC-1/versions']
  ])('%s %s is refused at Kong without a JWT', async (method, url) => {
    expect((await client.request({ method, url })).status).toBe(401);
  });

  it('saves versions, refuses a stale save, reads them back and answers where-used', async () => {
    const v1 = await client.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec: spec(steps), baseVersion: 0 }, auth());
    expect(v1.status).toBe(201);
    expect(v1.data.data).toMatchObject({ projectId: 1, testCaseId, version: 1, application: APP, elementRefs: ['Login.Email', 'Home.Banner'] });
    expect(typeof v1.data.data.testCaseVersion).toBe('number');
    // Login.Email exists in the object repository; Home.Banner does not.
    expect(v1.data.warnings).toEqual([`Element Home.Banner is not in the object repository for ${APP} yet`]);

    const stale = await client.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec: spec(steps), baseVersion: 0 }, auth());
    expect(stale.status).toBe(409);

    const v2 = await client.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec: spec(steps.slice(0, 2)), baseVersion: 1 }, auth());
    expect(v2.status).toBe(201);
    expect(v2.data.data.version).toBe(2);
    expect(v2.data.warnings).toEqual([]);

    const latest = await client.get(`/api/v1/automation/tests/${testCaseId}`, auth());
    expect(latest.data.data.version).toBe(2);
    expect(latest.data.data.spec.steps).toHaveLength(2);
    const versions = await client.get(`/api/v1/automation/tests/${testCaseId}/versions`, auth());
    expect(versions.data.data.map((v) => v.version)).toEqual([2, 1]);
    const one = await client.get(`/api/v1/automation/tests/${testCaseId}/versions/1`, auth());
    expect(one.data.data.spec.steps).toHaveLength(3);

    const banner = await client.get(`/api/v1/automation/tests/usage?application=${APP}&element=Home.Banner`, auth());
    expect(banner.data.data).toEqual([]);
    const emailUse = await client.get(`/api/v1/automation/tests/usage?application=${APP}&element=Login.Email`, auth());
    expect(emailUse.data.data).toEqual([{ testCaseId, version: 2, steps: [{ index: 1, step: steps[1] }] }]);

    // OR-03: counts per element, latest versions of this application only.
    const counts = await client.get(`/api/v1/automation/tests/usage/counts?application=${APP}`, auth());
    expect(counts.status).toBe(200);
    expect(counts.data.data).toEqual([{ element: 'Login.Email', tests: 1 }]);
    const none = await client.get(`/api/v1/automation/tests/usage/counts?application=${APP}-other`, auth());
    expect(none.data.data).toEqual([]);
  });

  it('two saves racing from the same version: exactly one is stored', async () => {
    const latest = (await client.get(`/api/v1/automation/tests/${testCaseId}`, auth())).data.data.version;
    const body = { spec: spec(steps), baseVersion: latest };
    const results = await Promise.all([1, 2, 3].map(() => client.post(`/api/v1/automation/tests/${testCaseId}/versions`, body, auth())));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const versions = await client.get(`/api/v1/automation/tests/${testCaseId}/versions`, auth());
    expect(versions.data.data[0].version).toBe(latest + 1);
  });

  // 2026-12-19 owner decisions: the keywords lost their dots, and this route
  // alone skips xss-clean, so both arrive as typed.
  it('an API step and a "<" in a step are stored as typed', async () => {
    const latest = (await client.get(`/api/v1/automation/tests/${testCaseId}`, auth())).data.data.version;
    const typed = [
      { apiRequest: { method: 'POST', url: '${env.apiUrl}/orders', headers: { 'X-Trace': 'a.b' }, body: { qty: 2 }, save: { id: '$.id' } } },
      { expectValue: { of: '${vars.id}', notEquals: '' } },
      { expect: { element: 'Login.Email', contains: 'Total < 10' } }
    ];
    const saved = await client.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec: spec(typed), baseVersion: latest }, auth());
    expect(saved.status).toBe(201);
    expect(saved.data.warnings).toEqual([]);
    const read = await client.get(`/api/v1/automation/tests/${testCaseId}`, auth());
    expect(read.data.data.spec.steps).toEqual(typed);
  });

  it('a test case that does not exist is 404', async () => {
    const resp = await client.post('/api/v1/automation/tests/TC-999999999/versions', { spec: { ...spec(steps), testCase: 'TC-999999999' }, baseVersion: 0 }, auth());
    expect(resp.status).toBe(404);
  });

  it('the legacy Gherkin routes still answer', async () => {
    const resp = await client.get('/api/v1/automation?limit=1', auth());
    expect(resp.status).toBe(200);
    expect(resp.data.success).toBe(true);
  });
});

// AD-05: step groups through Kong, for a real shared step in testRepoService.
describe('automationService step groups (live)', () => {
  let token;
  let shared;
  const auth = () => ({ headers: { Authorization: `Bearer ${token}`, ...SCOPE } });

  beforeAll(async () => {
    token = await getServiceToken();
    const ss = await client.post('/api/v1/sharedstep', { title: 'Log in as admin (live)', steps: [{ testStep: 'Log in', Expected: 'Home' }] }, auth());
    expect(ss.status).toBe(201);
    shared = ss.data.data;
  });

  afterAll(async () => {
    if (shared) await client.delete(`/api/v1/sharedstep/${shared._id}`, auth());
  });

  it('saves a group with a "<" intact, reads it back, and lists it with its title', async () => {
    const id = shared.SharedStepId;
    const group = { spec: 'srckube/v1', group: id, application: APP, params: ['user'], steps: [{ fill: { element: 'Login.Email', value: '${params.user}' } }, { expect: { element: 'Login.Email', contains: 'a < b' } }] };
    const saved = await client.post(`/api/v1/automation/tests/groups/${id}/versions`, { group, baseVersion: 0 }, auth());
    expect(saved.status).toBe(201);
    expect(saved.data.data).toMatchObject({ sharedStepId: id, version: 1, title: 'Log in as admin (live)' });
    const read = await client.get(`/api/v1/automation/tests/groups/${id}`, auth());
    expect(read.data.data.group).toEqual(group);
    const list = await client.get('/api/v1/automation/tests/groups', auth());
    expect(list.data.data.some((g) => g.sharedStepId === id && g.version === 1)).toBe(true);
    expect((await client.post(`/api/v1/automation/tests/groups/${id}/versions`, { group, baseVersion: 0 }, auth())).status).toBe(409);
  });
});
