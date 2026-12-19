const axios = require('axios');
const { getServiceToken } = require('../../shared/test-utils/getServiceToken');
const { PROJECT_ID_HEADER } = require('@srckube/service-core');

// Black-box HTTP tests against the running orchestrator (GR-6).
// Container: orchestratorservice. Kong route: /api/v1/runners.
// Runs against the Default Project, like the sibling suites.

const SCOPE = { [PROJECT_ID_HEADER]: '1' };
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';

const client = axios.create({ baseURL: BASE_URL, validateStatus: () => true });

describe('orchestratorService API (live)', () => {
  describe('every route requires authentication', () => {
    it.each([
      ['get', '/api/v1/runners'],
      ['post', '/api/v1/runners'],
      ['get', '/api/v1/runners/RNR-1'],
      ['delete', '/api/v1/runners/RNR-1']
    ])('%s %s rejects a request with no token', async (method, path) => {
      const resp = await client.request({ method, url: path });
      expect(resp.status).toBeGreaterThanOrEqual(400);
      expect(resp.status).not.toBe(404);
    });
  });

  describe('runner registration flow', () => {
    let token;
    let created;
    let registrationToken;
    const auth = () => ({ headers: { Authorization: `Bearer ${token}`, ...SCOPE } });

    beforeAll(async () => {
      token = await getServiceToken();
    });

    afterAll(async () => {
      if (created) await client.delete(`/api/v1/runners/${created.runnerId}`, auth());
    });

    it('registers a runner and returns its token exactly once', async () => {
      const resp = await client.post(
        '/api/v1/runners',
        { name: `live-test-runner-${Date.now()}`, kind: 'self-hosted', capabilities: ['browser:chromium', 'os:linux'] },
        auth()
      );
      expect(resp.status).toBe(201);
      expect(resp.data.success).toBe(true);
      expect(resp.data.registrationToken).toMatch(/^srk_rnr_[A-Za-z0-9_-]{43}$/);
      expect(resp.data.data.runnerId).toMatch(/^RNR-\d+$/);
      expect(resp.data.data.projectId).toBe(1);
      expect(resp.data.data.status).toBe('registered');
      expect(resp.data.data).not.toHaveProperty('tokenHash');
      created = resp.data.data;
      registrationToken = resp.data.registrationToken;
    });

    it('lists the runner without any token material', async () => {
      const resp = await client.get('/api/v1/runners', auth());
      expect(resp.status).toBe(200);
      expect(resp.data.data.some((r) => r.runnerId === created.runnerId)).toBe(true);
      const text = JSON.stringify(resp.data);
      expect(text).not.toContain('tokenHash');
      expect(text).not.toContain(registrationToken);
    });

    it('fetches the runner by runnerId', async () => {
      const resp = await client.get(`/api/v1/runners/${created.runnerId}`, auth());
      expect(resp.status).toBe(200);
      expect(resp.data.data.name).toBe(created.name);
      expect(JSON.stringify(resp.data)).not.toContain(registrationToken);
    });

    it('rejects an invalid capability with 400', async () => {
      const resp = await client.post('/api/v1/runners', { name: 'bad', kind: 'local', capabilities: ['Not Valid'] }, auth());
      expect(resp.status).toBe(400);
    });

    it('deregisters the runner, after which it is gone', async () => {
      const del = await client.delete(`/api/v1/runners/${created.runnerId}`, auth());
      expect(del.status).toBe(200);
      const after = await client.get(`/api/v1/runners/${created.runnerId}`, auth());
      expect(after.status).toBe(404);
      created = null;
    });
  });
});
