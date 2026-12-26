const axios = require('axios');
const { getServiceToken } = require('../../shared/test-utils/getServiceToken');
const { PROJECT_ID_HEADER } = require('@srckube/service-core');
const { loginJob } = require('../testHelpers/fixtures');

// Black-box tests of the job queue through Kong (GR-6, EX-05, EX-06).

const SCOPE = { [PROJECT_ID_HEADER]: '1' };
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const client = axios.create({ baseURL: BASE_URL, validateStatus: () => true });

describe('orchestratorService jobs (live)', () => {
  let token;
  const auth = () => ({ headers: { Authorization: `Bearer ${token}`, ...SCOPE } });
  const created = [];

  beforeAll(async () => {
    token = await getServiceToken();
  });

  afterAll(async () => {
    for (const jobId of created) await client.post(`/api/v1/jobs/${jobId}/cancel`, {}, auth());
  });

  it.each([
    ['get', '/api/v1/jobs'],
    ['post', '/api/v1/jobs'],
    ['get', '/api/v1/jobs/JOB-1'],
    ['post', '/api/v1/jobs/JOB-1/cancel']
  ])('%s %s is refused at Kong without a JWT', async (method, url) => {
    const resp = await client.request({ method, url });
    expect(resp.status).toBe(401);
    expect(resp.headers['x-kong-upstream-latency']).toBeUndefined();
  });

  it('queues, reads, lists and cancels a job', async () => {
    const resp = await client.post('/api/v1/jobs', loginJob(), auth());
    expect(resp.status).toBe(201);
    const job = resp.data.data;
    created.push(job.jobId);
    expect(job).toMatchObject({ projectId: 1, status: 'queued', requiredCapabilities: ['engine:playwright', 'browser:chromium'] });
    expect(job.elements.map((e) => e.name)).toEqual(['Login.Email', 'Login.Password', 'Login.SignIn', 'Home.Banner']);

    const one = await client.get(`/api/v1/jobs/${job.jobId}`, auth());
    expect(one.status).toBe(200);
    expect(one.data.data.spec).toEqual(loginJob().spec);

    const list = await client.get('/api/v1/jobs?status=queued', auth());
    expect(list.data.data.some((j) => j.jobId === job.jobId)).toBe(true);

    const cancelled = await client.post(`/api/v1/jobs/${job.jobId}/cancel`, {}, auth());
    expect(cancelled.status).toBe(200);
    expect(cancelled.data.data.status).toBe('cancelled');
    expect((await client.post(`/api/v1/jobs/${job.jobId}/cancel`, {}, auth())).status).toBe(409);
  });

  it('refuses an invalid spec with field errors', async () => {
    const body = loginJob();
    body.spec.steps[0] = { clik: { element: 'A.B' } };
    const resp = await client.post('/api/v1/jobs', body, auth());
    expect(resp.status).toBe(400);
    expect(resp.data.errors[0].path).toBe('steps[0]');
  });

  it('dotted names survive the security stack', async () => {
    const body = loginJob();
    body.spec.steps[1].fill.value = '${data.user.email}';
    body.data = [{ name: 'user.email', value: 'ann@example.com' }];
    const resp = await client.post('/api/v1/jobs', body, auth());
    expect(resp.status).toBe(201);
    created.push(resp.data.data.jobId);
    expect(resp.data.data.data).toEqual([{ name: 'user.email', value: 'ann@example.com' }]);
  });

  describe('a stored test, queued by testCaseId (AD-11)', () => {
    const app = 'live-jobs-' + Date.now();
    let testCaseId;
    let testCaseMongoId;
    const elementIds = [];

    beforeAll(async () => {
      const tc = await client.post('/api/v1/testrepo', { TestCaseSummary: 'AD-11 live stored job', TestCaseDescription: 'x' }, auth());
      expect(tc.status).toBe(201);
      testCaseId = tc.data.data.TestCaseId;
      testCaseMongoId = tc.data.data._id;
      for (const e of loginJob().elements) {
        const [page, name] = e.name.split('.');
        const resp = await client.post('/api/v1/objectrepo/elements', { application: app, page, name, locators: e.locators }, auth());
        expect(resp.status).toBe(201);
        elementIds.push(resp.data.data.elementId);
      }
      const spec = { ...loginJob().spec, testCase: testCaseId, application: app };
      const saved = await client.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec, baseVersion: 0 }, auth());
      expect(saved.status).toBe(201);
      expect(saved.data.warnings).toEqual([]);
    });

    afterAll(async () => {
      for (const id of elementIds) await client.delete(`/api/v1/objectrepo/elements/${id}`, auth());
      await client.delete(`/api/v1/testrepo/${testCaseMongoId}`, auth());
    });

    it('takes the spec from automationService and the locators from objectRepo', async () => {
      const { env, data } = loginJob();
      const resp = await client.post('/api/v1/jobs', { testCaseId, env, data }, auth());
      expect(resp.status).toBe(201);
      created.push(resp.data.data.jobId);
      expect(resp.data.data).toMatchObject({ testCaseId, automationVersion: 1, status: 'queued' });
      expect(resp.data.data.spec.application).toBe(app);
      expect(resp.data.data.elements.map((e) => e.name).sort()).toEqual(loginJob().elements.map((e) => e.name).sort());
    });

    it('an element deleted from the object repository is 400 at queue time', async () => {
      const removed = elementIds.pop();
      await client.delete(`/api/v1/objectrepo/elements/${removed}`, auth());
      const { env, data } = loginJob();
      const resp = await client.post('/api/v1/jobs', { testCaseId, env, data }, auth());
      expect(resp.status).toBe(400);
      expect(resp.data.error).toMatch(/is not in the object repository for live-jobs-/);
    });

    it('a test case with no automated test is 404', async () => {
      const resp = await client.post('/api/v1/jobs', { testCaseId: 'TC-999999999' }, auth());
      expect(resp.status).toBe(404);
    });

    // Saves a later version, so it runs last in this block.
    it('a step group is expanded at queue time, with its parameter filled (AD-05)', async () => {
      const ss = await client.post('/api/v1/sharedstep', { title: 'Sign in (live group)', steps: [] }, auth());
      expect(ss.status).toBe(201);
      try {
        const id = ss.data.data.SharedStepId;
        const group = { spec: 'srckube/v1', group: id, application: app, params: ['who'], steps: [{ fill: { element: 'Login.Email', value: '${params.who}' } }, { click: { element: 'Login.SignIn' } }] };
        expect((await client.post(`/api/v1/automation/tests/groups/${id}/versions`, { group, baseVersion: 0 }, auth())).status).toBe(201);
        const latest = (await client.get(`/api/v1/automation/tests/${testCaseId}`, auth())).data.data.version;
        const spec = { spec: 'srckube/v1', testCase: testCaseId, application: app, steps: [{ open: { url: '${env.baseUrl}/login' } }, { useGroup: { group: id, with: [{ name: 'who', value: '${data.email}' }] } }, { expectTitle: { contains: 'Home' } }] };
        expect((await client.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec, baseVersion: latest }, auth())).status).toBe(201);
        const { env, data } = loginJob();
        const resp = await client.post('/api/v1/jobs', { testCaseId, env, data }, auth());
        expect(resp.status).toBe(201);
        created.push(resp.data.data.jobId);
        expect(resp.data.data.spec.steps).toEqual([{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: '${data.email}' } }, { click: { element: 'Login.SignIn' } }, { expectTitle: { contains: 'Home' } }]);
      } finally {
        await client.delete(`/api/v1/sharedstep/${ss.data.data._id}`, auth());
      }
    });
  });
});
