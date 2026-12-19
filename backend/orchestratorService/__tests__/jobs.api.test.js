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
});
