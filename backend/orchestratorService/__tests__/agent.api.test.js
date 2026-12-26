const axios = require('axios');
const { getServiceToken } = require('../../shared/test-utils/getServiceToken');
const { PROJECT_ID_HEADER } = require('@srckube/service-core');
const { loginJob, loginClaim } = require('../testHelpers/fixtures');

// Black-box tests of the agent protocol through Kong (GR-6, EX-05, EX-07).
// Kong waves /api/v1/agent through (anonymous consumer); the orchestrator
// authenticates the runner token.

const SCOPE = { [PROJECT_ID_HEADER]: '1' };
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const client = axios.create({ baseURL: BASE_URL, validateStatus: () => true });

describe('orchestratorService agent protocol (live)', () => {
  let token;
  let runner;
  let runnerToken;
  const auth = () => ({ headers: { Authorization: `Bearer ${token}`, ...SCOPE } });
  const agent = () => ({ headers: { 'X-Runner-Token': runnerToken } });

  beforeAll(async () => {
    token = await getServiceToken();
    // Earlier runs may have left queued jobs in the Default Project; clear them
    // so the claim below gets this suite's job.
    const queued = await client.get('/api/v1/jobs?status=queued', auth());
    for (const j of queued.data.data || []) await client.post(`/api/v1/jobs/${j.jobId}/cancel`, {}, auth());
    const reg = await client.post(
      '/api/v1/runners',
      { name: `live-agent-${Date.now()}`, kind: 'local', capabilities: ['engine:playwright', 'browser:chromium'] },
      auth()
    );
    expect(reg.status).toBe(201);
    runner = reg.data.data;
    runnerToken = reg.data.registrationToken;
  }, 30000);

  afterAll(async () => {
    if (runner) await client.delete(`/api/v1/runners/${runner.runnerId}`, auth());
  });

  it('without a runner token, the SERVICE answers 401 (Kong waved it through)', async () => {
    const resp = await client.post('/api/v1/agent/heartbeat');
    expect(resp.status).toBe(401);
    expect(resp.data).toEqual({ success: false, error: 'Runner token missing or invalid' });
    expect(resp.headers['x-kong-upstream-latency']).toBeDefined();
  });

  it('a Keycloak JWT is not a runner token', async () => {
    const resp = await client.post('/api/v1/agent/heartbeat', {}, { headers: { Authorization: `Bearer ${token}` } });
    expect(resp.status).toBe(401);
  });

  it('heartbeat names the runner and its project', async () => {
    const resp = await client.post('/api/v1/agent/heartbeat', {}, agent());
    expect(resp.status).toBe(200);
    expect(resp.data.data).toEqual({ runnerId: runner.runnerId, projectId: 1, capabilities: ['engine:playwright', 'browser:chromium'] });
  });

  it('claims, reports and completes a job; the user sees the result', async () => {
    const queued = await client.post('/api/v1/jobs', loginJob(), auth());
    expect(queued.status).toBe(201);
    const { jobId } = queued.data.data;

    const claimed = await client.post('/api/v1/agent/jobs/claim', { waitMs: 2000 }, agent());
    expect(claimed.status).toBe(200);
    expect(claimed.data.data).toEqual({ jobId, kind: 'run', spec: loginJob().spec, ...loginClaim(), browser: 'chromium', secretNames: [] });

    const reported = await client.post(
      `/api/v1/agent/jobs/${jobId}/steps`,
      { index: 0, keyword: 'open', summary: 'Open http://localhost:4100/login', status: 'passed', durationMs: 40 },
      agent()
    );
    expect(reported.status).toBe(200);
    expect(reported.data.data).toEqual({ cancel: false });

    const done = await client.post(`/api/v1/agent/jobs/${jobId}/complete`, { status: 'passed' }, agent());
    expect(done.status).toBe(200);

    const seen = (await client.get(`/api/v1/jobs/${jobId}`, auth())).data.data;
    expect(seen).toMatchObject({ status: 'passed', runnerId: runner.runnerId });
    expect(seen.steps).toHaveLength(1);
    expect(seen.finishedAt).toBeTruthy();
  });

  it('a cancel reaches the runner in the reply to its next step', async () => {
    const { jobId } = (await client.post('/api/v1/jobs', loginJob(), auth())).data.data;
    expect((await client.post('/api/v1/agent/jobs/claim', { waitMs: 2000 }, agent())).data.data.jobId).toBe(jobId);
    await client.post(`/api/v1/jobs/${jobId}/cancel`, {}, auth());
    const reported = await client.post(
      `/api/v1/agent/jobs/${jobId}/steps`,
      { index: 0, keyword: 'open', summary: 'Open x', status: 'passed', durationMs: 1 },
      agent()
    );
    expect(reported.data.data).toEqual({ cancel: true });
    const done = await client.post(`/api/v1/agent/jobs/${jobId}/complete`, { status: 'cancelled' }, agent());
    expect(done.data.data.status).toBe('cancelled');
  });

  it('claim answers 204 when nothing is queued', async () => {
    expect((await client.post('/api/v1/agent/jobs/claim', { waitMs: 300 }, agent())).status).toBe(204);
  });

  // The claim's capability match and its compare-and-set run in Mongo itself;
  // these two prove them on the real database, not only the unit tests' store.
  it('claim skips a job whose capabilities the runner lacks (matched in Mongo)', async () => {
    const firefox = (await client.post('/api/v1/jobs', { ...loginJob(), browser: 'firefox' }, auth())).data.data.jobId;
    const chromium = (await client.post('/api/v1/jobs', loginJob(), auth())).data.data.jobId;
    const claimed = await client.post('/api/v1/agent/jobs/claim', { waitMs: 0 }, agent());
    expect(claimed.data.data.jobId).toBe(chromium);
    await client.post(`/api/v1/agent/jobs/${chromium}/complete`, { status: 'passed' }, agent());
    expect((await client.get(`/api/v1/jobs/${firefox}`, auth())).data.data.status).toBe('queued');
    await client.post(`/api/v1/jobs/${firefox}/cancel`, {}, auth());
  });

  it('two runners racing for one job: exactly one wins', async () => {
    const reg = await client.post('/api/v1/runners', { name: `live-agent-2-${Date.now()}`, kind: 'local', capabilities: ['engine:playwright', 'browser:chromium'] }, auth());
    const second = { headers: { 'X-Runner-Token': reg.data.registrationToken } };
    try {
      const { jobId } = (await client.post('/api/v1/jobs', loginJob(), auth())).data.data;
      const answers = await Promise.all([
        client.post('/api/v1/agent/jobs/claim', { waitMs: 0 }, agent()),
        client.post('/api/v1/agent/jobs/claim', { waitMs: 0 }, second)
      ]);
      expect(answers.map((r) => r.status).sort()).toEqual([200, 204]);
      const winner = answers[0].status === 200 ? agent() : second;
      await client.post(`/api/v1/agent/jobs/${jobId}/complete`, { status: 'passed' }, winner);
    } finally {
      await client.delete(`/api/v1/runners/${reg.data.data.runnerId}`, auth());
    }
  });

  it('deregistering the runner revokes its token at once', async () => {
    expect((await client.delete(`/api/v1/runners/${runner.runnerId}`, auth())).status).toBe(200);
    runner = null;
    expect((await client.post('/api/v1/agent/heartbeat', {}, agent())).status).toBe(401);
  });
});
