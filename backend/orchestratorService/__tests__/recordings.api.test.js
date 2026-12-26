const axios = require('axios');
const { getServiceToken } = require('../../shared/test-utils/getServiceToken');
const { PROJECT_ID_HEADER } = require('@srckube/service-core');

// Black-box tests of recording from a test case through Kong (RC-01, RC-05):
// a record job goes only to the runner it names, reports live lines, and
// completes with a base64 recording that survives the security stack intact.

const SCOPE = { [PROJECT_ID_HEADER]: '1' };
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const client = axios.create({ baseURL: BASE_URL, validateStatus: () => true });
const APP = `live-rec-${Date.now()}`;

describe('orchestratorService recordings (live)', () => {
  let token;
  let testCase;
  const runners = [];
  const elements = [];
  const auth = () => ({ headers: { Authorization: `Bearer ${token}`, ...SCOPE } });
  const as = (r) => ({ headers: { 'X-Runner-Token': r.token } });

  beforeAll(async () => {
    token = await getServiceToken();
    const queued = await client.get('/api/v1/jobs?status=queued', auth());
    for (const j of queued.data.data || []) await client.post(`/api/v1/jobs/${j.jobId}/cancel`, {}, auth());
    for (const name of ['A', 'B']) {
      const reg = await client.post('/api/v1/runners', { name: `live-rec-${name}-${Date.now()}`, kind: 'local', capabilities: ['engine:playwright', 'browser:chromium'] }, auth());
      expect(reg.status).toBe(201);
      runners.push({ ...reg.data.data, token: reg.data.registrationToken });
    }
    for (const r of runners) await client.post('/api/v1/agent/heartbeat', {}, as(r));
    const tc = await client.post('/api/v1/testrepo', { TestCaseSummary: 'RC-01 live recording', TestCaseDescription: 'x' }, auth());
    expect(tc.status).toBe(201);
    testCase = tc.data.data;
    const el = await client.post('/api/v1/objectrepo/elements', { application: APP, page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }] }, auth());
    expect(el.status).toBe(201);
    elements.push(el.data.data.elementId);
  }, 30000);

  afterAll(async () => {
    for (const id of elements) await client.delete(`/api/v1/objectrepo/elements/${id}`, auth());
    for (const r of runners) await client.delete(`/api/v1/runners/${r.runnerId}`, auth());
    if (testCase) await client.delete(`/api/v1/testrepo/${testCase._id}`, auth());
  });

  it('POST /api/v1/recordings is refused at Kong without a JWT', async () => {
    expect((await client.post('/api/v1/recordings', {})).status).toBe(401);
  });

  it('queues a recording for runner A only, reports lines, stops, and completes with the recording intact', async () => {
    const [a, b] = runners;
    const started = await client.post('/api/v1/recordings', { testCaseId: testCase.TestCaseId, runnerId: a.runnerId, application: APP, url: 'http://localhost:4100' }, auth());
    expect(started.status).toBe(201);
    const jobId = started.data.data.jobId;
    expect(started.data.data).toMatchObject({ kind: 'record', targetRunnerId: a.runnerId, record: { application: APP, url: 'http://localhost:4100', insertAfter: 0, baseVersion: 0 } });

    expect((await client.post('/api/v1/agent/jobs/claim', { waitMs: 0, kinds: ['run', 'record'] }, as(b))).status).toBe(204);
    const claimed = await client.post('/api/v1/agent/jobs/claim', { waitMs: 0, kinds: ['run', 'record'] }, as(a));
    expect(claimed.status).toBe(200);
    expect(claimed.data.data).toMatchObject({ jobId, kind: 'record', testCaseId: testCase.TestCaseId, elements: { 'Login.Email': [{ strategy: 'label', value: 'Email' }] } });

    const line = await client.post(`/api/v1/agent/jobs/${jobId}/recording`, { lines: ['1. Open ${env.baseUrl}/'] }, as(a));
    expect(line.data.data).toEqual({ stop: false, cancel: false });
    expect((await client.get(`/api/v1/recordings/${jobId}`, auth())).data.data.recordedLines).toEqual(['1. Open ${env.baseUrl}/']);
    expect((await client.post(`/api/v1/recordings/${jobId}/stop`, {}, auth())).status).toBe(200);
    expect((await client.post(`/api/v1/agent/jobs/${jobId}/recording`, {}, as(a))).data.data).toEqual({ stop: true, cancel: false });

    const recording = {
      spec: { spec: 'srckube/v1', testCase: testCase.TestCaseId, application: APP, steps: [{ open: { url: '${env.baseUrl}/' } }, { expect: { element: 'Cart.Total', contains: 'Total < 10' } }] },
      newElements: [{ page: 'Cart', name: 'Total', locators: [{ strategy: 'xpath', value: '//td[price<10]' }] }],
      samples: [{ column: 'qty', value: '<2>' }],
      notes: [],
      fragile: []
    };
    const done = await client.post(`/api/v1/agent/jobs/${jobId}/complete`, { status: 'passed', recordingBase64: Buffer.from(JSON.stringify(recording)).toString('base64') }, as(a));
    expect(done.status).toBe(200);
    const read = (await client.get(`/api/v1/recordings/${jobId}`, auth())).data.data;
    expect(read.status).toBe('passed');
    expect(read.recording).toEqual(recording);
    expect(read.resultState).toBeUndefined();
  });

  it('a runner that is not online is refused', async () => {
    const offline = await client.post('/api/v1/runners', { name: `live-rec-off-${Date.now()}`, kind: 'local', capabilities: [] }, auth());
    runners.push({ ...offline.data.data, token: offline.data.registrationToken });
    const resp = await client.post('/api/v1/recordings', { testCaseId: testCase.TestCaseId, runnerId: offline.data.data.runnerId, application: APP, url: 'http://localhost:4100' }, auth());
    expect(resp.status).toBe(409);
  });

  it('a recording is read only through /recordings, and only in its project', async () => {
    const started = await client.post('/api/v1/recordings', { testCaseId: testCase.TestCaseId, runnerId: runners[0].runnerId, application: APP, url: 'http://localhost:4100' }, auth());
    const jobId = started.data.data.jobId;
    const elsewhere = await client.get(`/api/v1/recordings/${jobId}`, { headers: { Authorization: `Bearer ${token}`, [PROJECT_ID_HEADER]: '999999' } });
    expect([403, 404]).toContain(elsewhere.status);
    expect((await client.post(`/api/v1/recordings/${jobId}/stop`, {}, auth())).data.data.status).toBe('cancelled');
  });
});
