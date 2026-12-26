const { createRbacProject } = require('../../shared/test-utils/rbacProject');
const { loginJob } = require('../testHelpers/fixtures');

// AM-06 (GV-01), live through Kong: real users in each project role.
// Registering and deleting runners need manage_runners (managers and admins);
// queueing and cancelling jobs need run_automation (contributors and up).

jest.setTimeout(60000);

describe('orchestratorService permissions (AM-06, live)', () => {
  let fx;
  const runner = (role) => ({ name: `am06-${role}-${Date.now()}`, kind: 'self-hosted', capabilities: ['engine:playwright', 'browser:chromium'] });

  beforeAll(async () => {
    fx = await createRbacProject('orch', '/api/v1/runners');
  });
  afterAll(async () => {
    if (!fx) return;
    const jobs = await fx.owner.get('/api/v1/jobs?status=queued');
    for (const j of jobs.data.data || []) await fx.owner.post(`/api/v1/jobs/${j.jobId}/cancel`, {});
    const runners = await fx.owner.get('/api/v1/runners');
    for (const r of runners.data.data || []) await fx.owner.delete(`/api/v1/runners/${r.runnerId}`);
    await fx.cleanup();
  });

  it.each([
    ['admin', 201],
    ['manager', 201],
    ['contributor', 403],
    ['viewer', 403]
  ])('%s registering a runner gets %i', async (role, status) => {
    const resp = await fx.as[role].post('/api/v1/runners', runner(role));
    expect(resp.status).toBe(status);
    if (status === 403) expect(resp.data).not.toHaveProperty('registrationToken');
  });

  // RC-01: an author may register their own computer as a personal runner.
  it.each([
    ['contributor', 201],
    ['viewer', 403]
  ])('%s registering a personal local runner gets %i', async (role, status) => {
    const resp = await fx.as[role].post('/api/v1/runners', { name: `rbac-local-${role}-${Date.now()}`, kind: 'local', capabilities: [] });
    expect(resp.status).toBe(status);
    if (status === 201) {
      expect(resp.data.data.personal).toBe(true);
      expect((await fx.as[role].delete(`/api/v1/runners/${resp.data.data.runnerId}`)).status).toBe(200);
    }
  });

  it.each([
    ['contributor', 403],
    ['viewer', 403],
    ['manager', 200],
    ['admin', 200]
  ])('%s deleting a runner gets %i', async (role, status) => {
    const made = await fx.owner.post('/api/v1/runners', runner(`del-${role}`));
    expect(made.status).toBe(201);
    const resp = await fx.as[role].delete(`/api/v1/runners/${made.data.data.runnerId}`);
    expect(resp.status).toBe(status);
  });

  it.each([
    ['admin', 201],
    ['manager', 201],
    ['contributor', 201],
    ['viewer', 403]
  ])('%s queueing a job gets %i', async (role, status) => {
    expect((await fx.as[role].post('/api/v1/jobs', loginJob())).status).toBe(status);
  });

  it.each([
    ['viewer', 403],
    ['contributor', 200],
    ['manager', 200],
    ['admin', 200]
  ])('%s cancelling a job gets %i', async (role, status) => {
    const queued = await fx.owner.post('/api/v1/jobs', loginJob());
    expect(queued.status).toBe(201);
    expect((await fx.as[role].post(`/api/v1/jobs/${queued.data.data.jobId}/cancel`, {})).status).toBe(status);
  });

  it('every role still reads runners and jobs', async () => {
    for (const role of Object.keys(fx.as)) {
      expect((await fx.as[role].get('/api/v1/runners')).status).toBe(200);
      expect((await fx.as[role].get('/api/v1/jobs')).status).toBe(200);
    }
  });
});
