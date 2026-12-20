const axios = require('axios');
const { execFileSync } = require('child_process');
const { createRbacProject } = require('../../shared/test-utils/rbacProject');
const { loginJob } = require('../testHelpers/fixtures');

// AM-16 / EX-03, live through Kong with a real user in each project role:
// environment settings and sealed secrets, protected environments, and a
// runner fetching its running job's secrets. The raw Mongo document is read
// through `docker exec` (as fixtureCleanup does) to prove encryption at rest.

jest.setTimeout(90000);

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const SECRET = `pa<ss-${Date.now().toString(36)}-"q"`;
const BASE = '/api/v1/run-environments';

function mongo(script) {
  const user = process.env.MONGO_ROOT_USER;
  const password = process.env.MONGO_ROOT_PASSWORD;
  if (!user || !password) throw new Error('Set MONGO_ROOT_USER/MONGO_ROOT_PASSWORD (backend/.env) to read the raw document');
  const uri = `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@localhost:27017/srckube-orchestrator?authSource=admin`;
  return execFileSync('docker', ['exec', '-i', 'mongodb', 'mongosh', uri, '--quiet', '--file', '/dev/stdin'], { input: script, encoding: 'utf8', timeout: 30000 });
}

const jobBody = (extra) => {
  const body = loginJob();
  delete body.env;
  return { ...body, ...extra };
};

describe('environment settings and secrets (AM-16, live)', () => {
  let fx;
  let staging;
  let prod;
  let runner;
  const agent = axios.create({ baseURL: BASE_URL, validateStatus: () => true });
  const asRunner = () => ({ headers: { 'X-Runner-Token': runner.token } });

  beforeAll(async () => {
    fx = await createRbacProject('envs', BASE);
    const s = await fx.owner.post('/api/v1/environments', { name: 'AM16 Staging', url: 'http://staging.invalid' });
    const p = await fx.owner.post('/api/v1/environments', { name: 'AM16 Prod', url: 'http://prod.invalid' });
    expect([s.status, p.status]).toEqual([201, 201]);
    staging = s.data.data._id;
    prod = p.data.data._id;
    const reg = await fx.owner.post('/api/v1/runners', { name: `am16-${Date.now()}`, kind: 'local', capabilities: ['engine:playwright', 'browser:chromium'] });
    expect(reg.status).toBe(201);
    runner = { id: reg.data.data.runnerId, token: reg.data.registrationToken };
  });

  afterAll(async () => {
    if (!fx) return;
    const jobs = await fx.owner.get('/api/v1/jobs?status=queued');
    for (const j of jobs.data.data || []) await fx.owner.post(`/api/v1/jobs/${j.jobId}/cancel`, {});
    if (runner) await fx.owner.delete(`/api/v1/runners/${runner.id}`);
    for (const id of [staging, prod]) if (id) await fx.owner.delete(`/api/v1/environments/${id}`);
    mongo(`db.environmentsettings.deleteMany({ projectId: ${fx.projectId} }); db.jobs.deleteMany({ projectId: ${fx.projectId} }); print('ok')`);
    await fx.cleanup();
  });

  it('is refused at Kong without a JWT', async () => {
    const resp = await agent.get(BASE);
    expect(resp.status).toBe(401);
    expect(resp.headers['x-kong-upstream-latency']).toBeUndefined();
  });

  it('only an admin sets a secret; nobody reads its value back', async () => {
    expect((await fx.as.manager.put(`${BASE}/${staging}/secrets/loginPassword`, { value: SECRET })).status).toBe(403);
    const set = await fx.as.admin.put(`${BASE}/${staging}/secrets/loginPassword`, { value: SECRET });
    expect(set.status).toBe(200);
    expect(set.data.data.secrets.map((x) => x.name)).toEqual(['loginPassword']);
    for (const role of Object.keys(fx.as)) {
      const read = await fx.as[role].get(`${BASE}/${staging}`);
      expect(read.status).toBe(200);
      expect(JSON.stringify(read.data)).not.toContain('pa<ss');
      expect(JSON.stringify(read.data)).not.toContain('enc:v1');
    }
  });

  it('the stored document holds the sealed value, not the secret', () => {
    const out = mongo(`const d = db.environmentsettings.findOne({ projectId: ${fx.projectId}, environmentId: '${staging}' }); print(d.secrets[0].value)`);
    expect(out.trim().startsWith('enc:v1:')).toBe(true);
    expect(out).not.toContain('pa<ss');
  });

  it('a protected environment: only managers and admins queue against it', async () => {
    expect((await fx.as.contributor.put(`${BASE}/${prod}`, { protected: true })).status).toBe(403);
    expect((await fx.as.admin.put(`${BASE}/${prod}`, { protected: true })).data.data.protected).toBe(true);
    const refused = await fx.as.contributor.post('/api/v1/jobs', jobBody({ environmentId: prod }));
    expect(refused.status).toBe(403);
    expect(refused.data.error).toBe('AM16 Prod is protected: running against it needs run_protected_environments');
    const queued = await fx.as.manager.post('/api/v1/jobs', jobBody({ environmentId: prod }));
    expect(queued.status).toBe(201);
    expect(queued.data.data.env).toEqual([{ name: 'baseUrl', value: 'http://prod.invalid' }]);
    expect((await fx.owner.post(`/api/v1/jobs/${queued.data.data.jobId}/cancel`, {})).status).toBe(200);

    // A contributor may edit the environment in releaseService, but a changed
    // URL stops protected runs until a manager confirms it.
    expect((await fx.as.contributor.put(`/api/v1/environments/${prod}`, { url: 'http://evil.invalid' })).status).toBe(200);
    const blocked = await fx.as.manager.post('/api/v1/jobs', jobBody({ environmentId: prod }));
    expect(blocked.status).toBe(409);
    expect((await fx.as.contributor.put(`${BASE}/${prod}`, { confirmUrl: true })).status).toBe(403);
    expect((await fx.as.manager.put(`${BASE}/${prod}`, { confirmUrl: true })).data.data.confirmedUrl).toBe('http://evil.invalid');
  });

  it('the body cannot repoint an environment', async () => {
    const resp = await fx.as.contributor.post('/api/v1/jobs', jobBody({ environmentId: staging, env: [{ name: 'baseUrl', value: 'http://evil.invalid' }] }));
    expect(resp.status).toBe(400);
  });

  it('the runner running the job fetches its secret; nobody else and no other time', async () => {
    const first = await fx.as.contributor.post('/api/v1/jobs', jobBody({ environmentId: staging }));
    const second = await fx.as.contributor.post('/api/v1/jobs', jobBody({ environmentId: staging }));
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.data.data.secretNames).toEqual(['loginPassword']);
    expect(JSON.stringify(first.data)).not.toContain('pa<ss');

    const claimed = await agent.post('/api/v1/agent/jobs/claim', { waitMs: 0 }, asRunner());
    expect(claimed.status).toBe(200);
    expect(claimed.data.data).toMatchObject({ jobId: first.data.data.jobId, secretNames: ['loginPassword'] });

    const fetched = await agent.post(`/api/v1/agent/jobs/${first.data.data.jobId}/secrets`, {}, asRunner());
    expect(fetched.status).toBe(200);
    expect(fetched.data.data.secrets).toEqual([{ name: 'loginPassword', value: SECRET }]);

    expect((await agent.post(`/api/v1/agent/jobs/${second.data.data.jobId}/secrets`, {}, asRunner())).status).toBe(409);
    expect((await agent.post(`/api/v1/agent/jobs/${first.data.data.jobId}/secrets`, {}, { headers: { 'X-Runner-Token': 'srk_rnr_nope' } })).status).toBe(401);

    await agent.post(`/api/v1/agent/jobs/${first.data.data.jobId}/complete`, { status: 'passed' }, asRunner());
    const after = await agent.post(`/api/v1/agent/jobs/${first.data.data.jobId}/secrets`, {}, asRunner());
    expect(after.status).toBe(409);

    const job = await fx.owner.get(`/api/v1/jobs/${first.data.data.jobId}`);
    expect(JSON.stringify(job.data)).not.toContain('pa<ss');
  });
});
