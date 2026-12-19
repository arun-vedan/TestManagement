const axios = require('axios');
const { getServiceToken } = require('../../shared/test-utils/getServiceToken');
const { PROJECT_ID_HEADER } = require('@srckube/service-core');
const { trackProject, trackOrganization, purgeTrackedFixtures } = require('../../shared/test-utils/fixtureCleanup');
const { loginJob } = require('../testHelpers/fixtures');

// Multi-tenancy isolation for the orchestrator's runner registry (AM-05,
// GV-04, NFR Multi-tenancy). Same two-axis design as the sibling suites:
// query-level filtering while a member of BOTH projects, then
// membership-level authorization after leaving project B.

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const USER_SERVICE_URL = process.env.TEST_USER_SERVICE_URL || 'http://localhost:8000';
const runId = Date.now();

function decodeJwtPayload(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

// Project-scope membership is cached briefly; a just-created project can 403 once or twice.
async function postWithCacheRetry(client, url, body, config, { retries = 8, delayMs = 400 } = {}) {
  let resp;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    resp = await client.post(url, body, config);
    if (resp.status !== 403) return resp;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return resp;
}

describe('orchestratorService tenant isolation (AM-05)', () => {
  let client;
  let userServiceClient;
  let sub;
  const projectAId = 1;
  let projectBId;
  let projectBMongoId;
  let runnerInB;
  const createdInA = [];

  const withScope = (projectId) => ({ headers: { [PROJECT_ID_HEADER]: String(projectId) } });

  beforeAll(async () => {
    const token = await getServiceToken();
    sub = decodeJwtPayload(token).sub;
    client = axios.create({ baseURL: BASE_URL, headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true });
    userServiceClient = axios.create({ baseURL: USER_SERVICE_URL, headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true });

    const orgResp = await userServiceClient.post('/api/v1/organizations', { name: 'AM-05 isolation org ' + runId, key: 'am05-iso-org-' + runId });
    expect(orgResp.status).toBe(201);
    trackOrganization(orgResp.data.data._id);

    const projResp = await userServiceClient.post('/api/v1/projects', {
      name: 'AM-05 isolation project B ' + runId,
      key: 'am05-iso-proj-b-' + runId,
      organizationId: orgResp.data.data._id
    });
    expect(projResp.status).toBe(201);
    projectBId = projResp.data.data.id;
    projectBMongoId = projResp.data.data._id;
    trackProject(projectBId);

    const createResp = await postWithCacheRetry(client, '/api/v1/runners', { name: 'runner of B', kind: 'self-hosted' }, withScope(projectBId));
    expect(createResp.status).toBe(201);
    expect(createResp.data.data.projectId).toBe(projectBId);
    runnerInB = createResp.data.data.runnerId;
  }, 30000);

  afterAll(async () => {
    for (const id of createdInA) await client.delete('/api/v1/runners/' + id, withScope(projectAId));
  });

  describe('1. Query-level isolation (member of both A and B)', () => {
    it("GET list scoped to A does not include B's runner", async () => {
      const resp = await client.get('/api/v1/runners', withScope(projectAId));
      expect(resp.status).toBe(200);
      expect(resp.data.data.some((r) => r.runnerId === runnerInB)).toBe(false);
    });

    it("GET list scoped to B DOES include B's runner (positive control)", async () => {
      const resp = await client.get('/api/v1/runners', withScope(projectBId));
      expect(resp.status).toBe(200);
      expect(resp.data.data.some((r) => r.runnerId === runnerInB)).toBe(true);
      resp.data.data.forEach((r) => expect(r.projectId).toBe(projectBId));
    });

    it("GET single, scoped to A, is 404 for B's runner", async () => {
      expect((await client.get('/api/v1/runners/' + runnerInB, withScope(projectAId))).status).toBe(404);
    });

    it("DELETE, scoped to A, cannot delete B's runner", async () => {
      expect((await client.delete('/api/v1/runners/' + runnerInB, withScope(projectAId))).status).toBe(404);
      expect((await client.get('/api/v1/runners/' + runnerInB, withScope(projectBId))).status).toBe(200);
    });

    // Positive control for DELETE, and the cleanup: once section 2 removes
    // membership of B, nothing could delete this runner any more.
    it("DELETE, scoped to B, deregisters B's runner", async () => {
      expect((await client.delete('/api/v1/runners/' + runnerInB, withScope(projectBId))).status).toBe(200);
      expect((await client.get('/api/v1/runners/' + runnerInB, withScope(projectBId))).status).toBe(404);
    });
  });

  describe('1b. Jobs and the agent protocol (EX-05)', () => {
    let runnerB;
    let tokenB;
    let jobInA;

    beforeAll(async () => {
      const reg = await postWithCacheRetry(
        client,
        '/api/v1/runners',
        { name: 'agent of B', kind: 'local', capabilities: ['engine:playwright', 'browser:chromium'] },
        withScope(projectBId)
      );
      expect(reg.status).toBe(201);
      runnerB = reg.data.data.runnerId;
      tokenB = reg.data.registrationToken;
      const queued = await client.post('/api/v1/jobs', loginJob(), withScope(projectAId));
      expect(queued.status).toBe(201);
      jobInA = queued.data.data.jobId;
    }, 30000);

    afterAll(async () => {
      await client.post(`/api/v1/jobs/${jobInA}/cancel`, {}, withScope(projectAId));
      await client.delete('/api/v1/runners/' + runnerB, withScope(projectBId));
    });

    const asB = () => ({ headers: { 'X-Runner-Token': tokenB } });

    it("B's runner cannot claim A's queued job", async () => {
      expect((await client.post('/api/v1/agent/jobs/claim', { waitMs: 0 }, asB())).status).toBe(204);
      expect((await client.get('/api/v1/jobs/' + jobInA, withScope(projectAId))).data.data.status).toBe('queued');
    });

    it("B's runner cannot report on or complete A's job", async () => {
      const step = { index: 0, keyword: 'open', summary: 'x', status: 'passed', durationMs: 1 };
      expect((await client.post(`/api/v1/agent/jobs/${jobInA}/steps`, step, asB())).status).toBe(409);
      expect((await client.post(`/api/v1/agent/jobs/${jobInA}/complete`, { status: 'passed' }, asB())).status).toBe(409);
    });

    it("a runner token ignores X-Project-Id: claiming 'as A' still only sees B", async () => {
      const resp = await client.post('/api/v1/agent/jobs/claim', { waitMs: 0 }, { headers: { 'X-Runner-Token': tokenB, [PROJECT_ID_HEADER]: String(projectAId) } });
      expect(resp.status).toBe(204);
    });

    it("A's job is invisible scoped to B", async () => {
      expect((await client.get('/api/v1/jobs/' + jobInA, withScope(projectBId))).status).toBe(404);
      const list = await client.get('/api/v1/jobs', withScope(projectBId));
      expect(list.data.data.some((j) => j.jobId === jobInA)).toBe(false);
    });
  });

  describe('2. Membership-level authorization (identity is NOT a member of B)', () => {
    beforeAll(async () => {
      const resp = await userServiceClient.delete('/api/v1/projects/' + projectBMongoId + '/members/' + sub);
      expect([200, 204]).toContain(resp.status);
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }, 20000);

    it('claiming scope B outright is rejected with 403', async () => {
      expect((await client.get('/api/v1/runners', withScope(projectBId))).status).toBe(403);
    });

    it('registering a runner in scope B is rejected with 403', async () => {
      expect((await client.post('/api/v1/runners', { name: 'x', kind: 'local' }, withScope(projectBId))).status).toBe(403);
    });

    it('missing X-Project-Id is rejected with 403', async () => {
      expect((await client.get('/api/v1/runners')).status).toBe(403);
    });

    it('an unknown projectId is rejected with 403', async () => {
      expect((await client.get('/api/v1/runners', withScope(99999999))).status).toBe(403);
    });
  });

  describe('3. projectId comes from the verified header, never the body', () => {
    it('ignores a forged projectId in the registration payload', async () => {
      const resp = await postWithCacheRetry(client, '/api/v1/runners', { name: 'runner A', kind: 'local', projectId: 99999999 }, withScope(projectAId));
      expect(resp.status).toBe(201);
      expect(resp.data.data.projectId).toBe(projectAId);
      createdInA.push(resp.data.data.runnerId);
    });
  });
});

afterAll(() => {
  purgeTrackedFixtures();
});
