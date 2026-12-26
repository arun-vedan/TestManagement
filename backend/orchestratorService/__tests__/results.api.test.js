const axios = require('axios');
const { execFileSync } = require('child_process');
const { createRbacProject } = require('../../shared/test-utils/rbacProject');
const { loginJob } = require('../testHelpers/fixtures');

// RS-01 / RS-02, live through Kong and the real Redis stream: a finished
// stored-test job lands in testPlanExecutionService, in a run of its own or in
// the run it named, exactly once. The runner is played by this suite (claim,
// steps, complete), as in agent.api.test.js.

jest.setTimeout(120000);

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mongo(db, script) {
  const user = process.env.MONGO_ROOT_USER;
  const password = process.env.MONGO_ROOT_PASSWORD;
  if (!user || !password) throw new Error('Set MONGO_ROOT_USER/MONGO_ROOT_PASSWORD (backend/.env)');
  const uri = `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@localhost:27017/${db}?authSource=admin`;
  return execFileSync('docker', ['exec', '-i', 'mongodb', 'mongosh', uri, '--quiet', '--file', '/dev/stdin'], { input: script, encoding: 'utf8', timeout: 30000 });
}

describe('automated results land on test cases (RS-01, live)', () => {
  let fx;
  let runner;
  let testCaseId;
  let testCaseMongoId;
  const app = `live-results-${Date.now()}`;
  const elementIds = [];
  const runIds = [];
  const agent = axios.create({ baseURL: BASE_URL, validateStatus: () => true });
  const asRunner = () => ({ headers: { 'X-Runner-Token': runner.token } });
  const { env, data } = loginJob();

  beforeAll(async () => {
    fx = await createRbacProject('results', '/api/v1/jobs');
    const tc = await fx.owner.post('/api/v1/testrepo', { TestCaseSummary: 'RS-01 live login', TestCaseDescription: 'x' });
    expect(tc.status).toBe(201);
    testCaseId = tc.data.data.TestCaseId;
    testCaseMongoId = tc.data.data._id;
    for (const e of loginJob().elements) {
      const [page, name] = e.name.split('.');
      const resp = await fx.owner.post('/api/v1/objectrepo/elements', { application: app, page, name, locators: e.locators });
      expect(resp.status).toBe(201);
      elementIds.push(resp.data.data.elementId);
    }
    const saved = await fx.owner.post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec: { ...loginJob().spec, testCase: testCaseId, application: app }, baseVersion: 0 });
    expect(saved.status).toBe(201);
    const reg = await fx.owner.post('/api/v1/runners', { name: `rs01-${Date.now()}`, kind: 'local', capabilities: ['engine:playwright', 'browser:chromium'] });
    expect(reg.status).toBe(201);
    runner = { id: reg.data.data.runnerId, token: reg.data.registrationToken };
  });

  afterAll(async () => {
    if (!fx) return;
    for (const id of runIds) await fx.owner.delete(`/api/v1/testexecution/${id}`);
    if (runner) await fx.owner.delete(`/api/v1/runners/${runner.id}`);
    for (const id of elementIds) await fx.owner.delete(`/api/v1/objectrepo/elements/${id}`);
    if (testCaseMongoId) await fx.owner.delete(`/api/v1/testrepo/${testCaseMongoId}`);
    mongo('srckube-orchestrator', `db.jobs.deleteMany({ projectId: ${fx.projectId} }); print('ok')`);
    mongo('srckube-testexecution', `db.testexecutions.deleteMany({ projectId: ${fx.projectId} }); print('ok')`);
    await fx.cleanup();
  });

  /** Queues the stored test, plays the runner, and returns the finished job. */
  async function run({ extra = {}, steps = 2, failAt = null, cancelAfter = null } = {}) {
    const queued = await fx.owner.post('/api/v1/jobs', { testCaseId, env, data, ...extra });
    expect(queued.status).toBe(201);
    const { jobId } = queued.data.data;
    const claimed = await agent.post('/api/v1/agent/jobs/claim', { waitMs: 0 }, asRunner());
    expect(claimed.data.data.jobId).toBe(jobId);
    for (let i = 0; i < steps; i += 1) {
      const failed = i === failAt;
      const step = { index: i, keyword: i === 0 ? 'open' : 'fill', summary: `step ${i + 1}`, status: failed ? 'failed' : 'passed', durationMs: 10 + i, ...(failed ? { error: { kind: 'assertion', message: 'Home.Banner is not visible' } } : {}) };
      expect((await agent.post(`/api/v1/agent/jobs/${jobId}/steps`, step, asRunner())).status).toBe(200);
      if (cancelAfter === i) expect((await fx.owner.post(`/api/v1/jobs/${jobId}/cancel`, {})).status).toBe(200);
    }
    const status = failAt !== null ? 'failed' : 'passed';
    const done = await agent.post(`/api/v1/agent/jobs/${jobId}/complete`, { status, ...(failAt !== null ? { error: { kind: 'assertion', message: 'Home.Banner is not visible' } } : {}) }, asRunner());
    expect(done.status).toBe(200);
    return done.data.data;
  }

  /** The automation run a job created, once the stream has delivered it. */
  async function runOf(jobId) {
    for (let i = 0; i < 60; i += 1) {
      const list = await fx.owner.get(`/api/v1/testexecution?automationJobId=${jobId}`);
      expect(list.status).toBe(200);
      if (list.data.data.length > 0) {
        list.data.data.forEach((r) => runIds.includes(r._id) || runIds.push(r._id));
        return list.data.data;
      }
      await sleep(500);
    }
    throw new Error(`No run appeared for ${jobId}`);
  }

  it('a passed job gets a run of its own, bound to the test case, version, runner and steps', async () => {
    const job = await run();
    expect(job.resultState).toBe('pending');
    const [execution, ...more] = await runOf(job.jobId);
    expect(more).toEqual([]);
    expect(execution).toMatchObject({ projectId: fx.projectId, source: 'automation', automationJobId: job.jobId });
    expect(execution.TestCases).toHaveLength(1);
    expect(execution.TestCases[0]).toMatchObject({
      TestCaseId: testCaseId,
      TestCaseSummary: 'RS-01 live login',
      TestStatus: 'Pass',
      automationJobId: job.jobId,
      automationVersion: 1,
      runnerId: runner.id,
      browser: 'chromium',
      TestSteps: []
    });
    expect(execution.TestCases[0].automationSteps.map((s) => [s.index, s.status, s.durationMs])).toEqual([[0, 'passed', 10], [1, 'passed', 11]]);
    const after = await fx.owner.get(`/api/v1/jobs/${job.jobId}`);
    expect(after.data.data.resultState).toBe('published');
  });

  it('a failed job is Fail, with the failing step’s error', async () => {
    const job = await run({ failAt: 1 });
    const [execution] = await runOf(job.jobId);
    const row = execution.TestCases[0];
    expect(row).toMatchObject({ TestStatus: 'Fail', errorMessage: 'Home.Banner is not visible' });
    expect(row.automationSteps[1]).toMatchObject({ status: 'failed', errorMessage: 'Home.Banner is not visible' });
  });

  it('a running job that is cancelled records nothing; its steps stay on the job', async () => {
    const job = await run({ steps: 1, cancelAfter: 0 });
    expect(job.status).toBe('cancelled');
    expect(job.resultState).toBeUndefined();
    expect(job.steps).toHaveLength(1);
    await sleep(1500);
    expect((await fx.owner.get(`/api/v1/testexecution?automationJobId=${job.jobId}`)).data.data).toEqual([]);
  });

  it('a client cannot plant automation fields on a run', async () => {
    const forged = await fx.owner.post('/api/v1/testexecution', {
      source: 'automation',
      automationJobId: 'JOB-999999999',
      TestCases: [{ TestCaseId: testCaseId, TestStatus: 'No Run', automationJobId: 'JOB-999999999', finishedAt: '2099-01-01T00:00:00Z' }]
    });
    expect(forged.status).toBe(201);
    runIds.push(forged.data.data._id);
    expect(forged.data.data.source).toBe('ui');
    expect(forged.data.data.automationJobId).toBeUndefined();
    expect(forged.data.data.TestCases[0].automationJobId).toBeUndefined();
    expect(forged.data.data.TestCases[0].finishedAt).toBeUndefined();
    const put = await fx.owner.put(`/api/v1/testexecution/${forged.data.data._id}`, { automationJobId: 'JOB-999999999', source: 'automation' });
    expect(put.data.data.automationJobId).toBeUndefined();
    expect(put.data.data.source).toBe('ui');
  });

  it('a job cancelled before it ran records nothing', async () => {
    const queued = await fx.owner.post('/api/v1/jobs', { testCaseId, env, data });
    const cancelled = await fx.owner.post(`/api/v1/jobs/${queued.data.data.jobId}/cancel`, {});
    expect(cancelled.data.data.status).toBe('cancelled');
    expect(cancelled.data.data.resultState).toBeUndefined();
  });

  it('a named run gets its row filled, and its other rows are untouched', async () => {
    const created = await fx.owner.post('/api/v1/testexecution', {
      TestCases: [
        { TestCaseId: testCaseId, TestStatus: 'No Run', TestSteps: [{ testStep: 'manual step', Expected: 'ok', status: 'No Run' }] },
        { TestCaseId: 'TC-999999', TestStatus: 'No Run' }
      ]
    });
    expect(created.status).toBe(201);
    const runId = created.data.data._id;
    runIds.push(runId);

    const refused = await fx.owner.post('/api/v1/jobs', { testCaseId, env, data, testExecutionId: '65a1b2c3d4e5f60718293a99' });
    expect(refused.status).toBe(404);

    const job = await run({ extra: { testExecutionId: runId } });
    expect(job).toMatchObject({ testExecutionId: runId, runName: created.data.data.TestExecutionId });
    let row;
    for (let i = 0; i < 60 && !(row && row.automationJobId); i += 1) {
      const read = await fx.owner.get(`/api/v1/testexecution/${runId}`);
      row = read.data.data.TestCases.find((tc) => tc.TestCaseId === testCaseId);
      if (!row.automationJobId) await sleep(500);
    }
    expect(row).toMatchObject({ automationJobId: job.jobId, TestStatus: 'Pass' });
    expect(row.TestSteps).toEqual([expect.objectContaining({ testStep: 'manual step' })]);
    const read = await fx.owner.get(`/api/v1/testexecution/${runId}`);
    expect(read.data.data.TestCases.find((tc) => tc.TestCaseId === 'TC-999999')).toMatchObject({ TestStatus: 'No Run' });
    expect(read.data.data.TestCases.find((tc) => tc.TestCaseId === 'TC-999999').automationJobId).toBeUndefined();
    expect((await fx.owner.get(`/api/v1/testexecution?automationJobId=${job.jobId}`)).data.data).toEqual([]);

    // Filled again by a later failing job, then a passing one: no field of an
    // earlier result lingers.
    const failed = await run({ extra: { testExecutionId: runId }, failAt: 1 });
    const passed = await run({ extra: { testExecutionId: runId } });
    let last;
    for (let i = 0; i < 60 && !(last && last.automationJobId === passed.jobId); i += 1) {
      await sleep(500);
      last = (await fx.owner.get(`/api/v1/testexecution/${runId}`)).data.data.TestCases.find((tc) => tc.TestCaseId === testCaseId);
    }
    expect(failed.status).toBe('failed');
    expect(last).toMatchObject({ automationJobId: passed.jobId, TestStatus: 'Pass' });
    expect(last.errorMessage).toBeUndefined();
    expect(last.automationSteps.every((st) => st.status === 'passed')).toBe(true);
  });

  it('a result published twice still makes one run', async () => {
    const job = await run();
    await runOf(job.jobId);
    // Put it back in the outbox, as if Redis had refused it, and let the sweeper publish it again.
    mongo('srckube-orchestrator', `db.jobs.updateOne({ projectId: ${fx.projectId}, jobId: '${job.jobId}' }, { $set: { resultState: 'pending' } }); print('ok')`);
    let state;
    for (let i = 0; i < 50 && state !== 'published'; i += 1) {
      await sleep(500);
      state = (await fx.owner.get(`/api/v1/jobs/${job.jobId}`)).data.data.resultState;
    }
    expect(state).toBe('published');
    await sleep(2000);
    expect(await runOf(job.jobId)).toHaveLength(1);
  });

  it('the case\'s automated results are readable in its project only (RS-02 read route)', async () => {
    const job = await run({ failAt: 1 });
    await runOf(job.jobId);
    const read = await fx.as.viewer.get(`/api/v1/testexecution/automation-results?testCaseId=${testCaseId}`);
    expect(read.status).toBe(200);
    const mine = read.data.data.find((r) => r.automationJobId === job.jobId);
    expect(mine).toMatchObject({ testCaseId, status: 'Fail', automationVersion: 1, runnerId: runner.id, errorMessage: 'Home.Banner is not visible' });
    expect(mine.automationSteps.map((st) => st.status)).toEqual(['passed', 'failed']);
    expect(mine.runName).toMatch(/^Run-/);
    // Newest first.
    const times = read.data.data.map((r) => r.finishedAt);
    expect([...times].sort().reverse()).toEqual(times);
    expect(read.data.data.every((r) => r.testCaseId === testCaseId && r.automationJobId)).toBe(true);

    expect((await fx.as.viewer.get('/api/v1/testexecution/automation-results?testCaseId=bad')).status).toBe(400);

    const other = await createRbacProject('resultsb', '/api/v1/testexecution');
    try {
      const outside = await other.as.admin.get(`/api/v1/testexecution/automation-results?testCaseId=${testCaseId}`);
      expect(outside.status).toBe(200);
      expect(outside.data.data).toEqual([]);
    } finally {
      await other.cleanup();
    }
  });

  // PB-06: a data-driven run. Each dataset row is its own job and its own
  // iteration row, all in one run; a named run gets its missing iteration rows.
  it('runs each dataset row as its own iteration of one run, with its data values', async () => {
    // Its own test case, so nothing earlier in this file can disturb it.
    const tc = await fx.owner.post('/api/v1/testrepo', { TestCaseSummary: 'PB-06 live data rows', TestCaseDescription: 'x' });
    expect(tc.status).toBe(201);
    const caseId = tc.data.data.TestCaseId;
    const caseMongoId = tc.data.data._id;
    expect((await fx.owner.post(`/api/v1/automation/tests/${caseId}/versions`, { spec: { ...loginJob().spec, testCase: caseId, application: app }, baseVersion: 0 })).status).toBe(201);
    const ds = await fx.owner.post('/api/v1/dataset', { title: 'PB-06 live logins', columns: ['email'], rows: [['ann@example.com'], ['bob@example.com']] });
    expect(ds.status).toBe(201);
    try {
      const bound = await fx.owner.put(`/api/v1/testrepo/${caseMongoId}`, { datasetId: ds.data.data._id });
      expect([bound.status, bound.data && bound.data.error]).toEqual([200, undefined]);
      const queued = await fx.owner.post('/api/v1/jobs', { testCaseId: caseId, env, dataRows: 'all' });
      expect(queued.status).toBe(201);
      expect(queued.data.jobs).toHaveLength(2);
      const batchId = queued.data.batchId;
      for (let i = 0; i < 2; i += 1) {
        const claimed = await agent.post('/api/v1/agent/jobs/claim', { waitMs: 0 }, asRunner());
        expect(claimed.data.data.data).toEqual({ email: i === 0 ? 'ann@example.com' : 'bob@example.com' });
        const id = claimed.data.data.jobId;
        await agent.post(`/api/v1/agent/jobs/${id}/steps`, { index: 0, keyword: 'open', summary: 'step 1', status: 'passed', durationMs: 5 }, asRunner());
        await agent.post(`/api/v1/agent/jobs/${id}/complete`, i === 0 ? { status: 'passed' } : { status: 'failed', error: { kind: 'assertion', message: 'nope' } }, asRunner());
      }
      let run;
      for (let t = 0; t < 60 && !(run && run.TestCases.length === 2); t += 1) {
        await sleep(500);
        const list = await fx.owner.get('/api/v1/testexecution', { params: { automationBatchId: batchId } });
        run = (list.data.data || [])[0];
      }
      expect(run).toBeDefined();
      runIds.push(run._id);
      const rows = [...run.TestCases].sort((a, b) => a.iterationIndex - b.iterationIndex);
      expect(rows.map((r) => [r.iterationIndex, r.TestStatus, r.iterationValues && r.iterationValues.email])).toEqual([
        [0, 'Pass', 'ann@example.com'],
        [1, 'Fail', 'bob@example.com']
      ]);
      const forCase = await fx.as.viewer.get(`/api/v1/testexecution/runs-for-case?testCaseId=${caseId}`);
      expect(forCase.status).toBe(200);
      // Automation's own runs are not offered as targets for a later run (review I2).
      expect(forCase.data.data.some((r) => r.runId === run._id)).toBe(false);
    } finally {
      await fx.owner.delete(`/api/v1/testrepo/${caseMongoId}`);
      await fx.owner.delete(`/api/v1/dataset/${ds.data.data._id}`);
    }
  });
});

