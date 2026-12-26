// The agent protocol (EX-05, EX-07): runner-token auth, heartbeat, claim,
// step reports and completion. Real Express, real requireRunner, real models
// in an in-memory store; the live suite (../agent.api.test.js) covers the
// same routes through Kong.

process.env.CREDENTIAL_KEYS = `t1:${Buffer.alloc(32, 9).toString('base64')}`;
process.env.CREDENTIAL_ACTIVE_KEY_ID = 't1';

const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const { errorHandler, encryptSecret, decryptSecret } = require('@srckube/service-core');
const Job = require('../../models/job');
const Runner = require('../../models/runner');
const EnvironmentSettings = require('../../models/environmentSettings');
const { secretContext } = require('../../lib/environmentSettings');
const { createRequireRunner } = require('../../middleware/requireRunner');
const { createAgentRouter } = require('../../routes/agent');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');
const { loginJob, loginClaim } = require('../../testHelpers/fixtures');

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
let runnerSeq = 0;
let jobSeq = 0;

async function addRunner(runners, { projectId = 7, capabilities = ['engine:playwright', 'browser:chromium'] } = {}) {
  runnerSeq += 1;
  const token = `srk_rnr_${crypto.randomBytes(32).toString('base64url')}`;
  const runner = await runners.create({
    id: runnerSeq,
    runnerId: `RNR-${runnerSeq}`,
    projectId,
    name: `runner ${runnerSeq}`,
    kind: 'local',
    capabilities,
    tokenHash: sha256(token),
    tokenPrefix: token.slice(0, 12)
  });
  return { runner, token };
}

async function addJob(jobs, { projectId = 7, browser = 'chromium', queuedAt = new Date(), ...rest } = {}) {
  jobSeq += 1;
  return jobs.create({
    ...loginJob(),
    id: jobSeq,
    jobId: `JOB-${jobSeq}`,
    projectId,
    browser,
    requiredCapabilities: ['engine:playwright', `browser:${browser}`],
    queuedAt,
    ...rest
  });
}

function buildApp({ now, onFinished } = {}) {
  const runners = memoryStore(Runner);
  const jobs = memoryStore(Job);
  const settings = memoryStore(EnvironmentSettings);
  const app = express();
  app.use(express.json());
  app.use(
    '/api/v1/agent',
    createAgentRouter({ requireRunner: createRequireRunner({ Runner: runners }), Job: jobs, Runner: runners, EnvironmentSettings: settings, crypto: { decryptSecret }, pollMs: 5, maxWaitMs: 200, now, onFinished })
  );
  app.use(errorHandler);
  return { app, runners, jobs, settings };
}

const as = (token) => ({ 'X-Runner-Token': token });
const claim = (app, token, waitMs = 0, kinds = ['run', 'record']) => request(app).post('/api/v1/agent/jobs/claim').set(as(token)).send({ waitMs, kinds });
const step = (index, extra = {}) => ({ index, keyword: 'open', summary: 'Open http://x', status: 'passed', durationMs: 12, ...extra });

let consoleLog;
beforeAll(() => {
  consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => consoleLog.mockRestore());

describe('runner token', () => {
  test('401 without a token, with an unknown token, and with a token missing the prefix, all with one message', async () => {
    const { app, runners } = buildApp();
    const { token } = await addRunner(runners);
    const answers = await Promise.all([
      request(app).post('/api/v1/agent/heartbeat'),
      request(app).post('/api/v1/agent/heartbeat').set(as('srk_rnr_unknown')),
      request(app).post('/api/v1/agent/heartbeat').set(as(token.slice(8)))
    ]);
    for (const resp of answers) {
      expect(resp.status).toBe(401);
      expect(resp.body).toEqual({ success: false, error: 'Runner token missing or invalid' });
    }
  });

  test('a Keycloak bearer token is not a runner token', async () => {
    const { app } = buildApp();
    expect((await request(app).post('/api/v1/agent/heartbeat').set('Authorization', 'Bearer eyJ.x.y')).status).toBe(401);
  });

  test('heartbeat returns identity and marks the runner online', async () => {
    const { app, runners } = buildApp();
    const { token } = await addRunner(runners);
    const resp = await request(app).post('/api/v1/agent/heartbeat').set(as(token));
    expect(resp.status).toBe(200);
    expect(resp.body.data).toEqual({ runnerId: 'RNR-' + runnerSeq, projectId: 7, capabilities: ['engine:playwright', 'browser:chromium'] });
    expect(runners.docs[0].status).toBe('online');
    expect(runners.docs[0].lastSeenAt).toBeInstanceOf(Date);
  });

  test("a deregistered runner's token is refused on the next request", async () => {
    const { app, runners } = buildApp();
    const { token } = await addRunner(runners);
    expect((await request(app).post('/api/v1/agent/heartbeat').set(as(token))).status).toBe(200);
    runners.docs.splice(0, 1);
    expect((await request(app).post('/api/v1/agent/heartbeat').set(as(token))).status).toBe(401);
  });
});

describe('POST /jobs/claim', () => {
  test("returns the oldest queued job in the runner's project, and marks it running", async () => {
    const { app, runners, jobs } = buildApp();
    const { runner, token } = await addRunner(runners);
    const older = await addJob(jobs, { queuedAt: new Date('2026-12-19T10:00:00Z') });
    await addJob(jobs, { queuedAt: new Date('2026-12-19T10:01:00Z') });
    const resp = await claim(app, token);
    expect(resp.status).toBe(200);
    expect(resp.body.data).toEqual({
      jobId: older.jobId,
      kind: 'run',
      spec: loginJob().spec,
      elements: loginClaim().elements,
      env: loginClaim().env,
      data: loginClaim().data,
      browser: 'chromium',
      secretNames: []
    });
    expect(jobs.docs[0]).toMatchObject({ status: 'running', runnerId: runner.runnerId });
    expect(jobs.docs[0].startedAt).toBeInstanceOf(Date);
    expect(jobs.docs[0].lastReportAt).toBeInstanceOf(Date);
  });

  test('skips a job whose capabilities the runner lacks', async () => {
    const { app, runners, jobs } = buildApp();
    const { token } = await addRunner(runners);
    await addJob(jobs, { browser: 'firefox', queuedAt: new Date('2026-12-19T10:00:00Z') });
    const chromium = await addJob(jobs, { queuedAt: new Date('2026-12-19T10:01:00Z') });
    expect((await claim(app, token)).body.data.jobId).toBe(chromium.jobId);
    expect((await claim(app, token)).status).toBe(204);
  });

  test("never returns another project's job", async () => {
    const { app, runners, jobs } = buildApp();
    const { token } = await addRunner(runners, { projectId: 8 });
    await addJob(jobs, { projectId: 7 });
    expect((await claim(app, token)).status).toBe(204);
    expect(jobs.docs[0].status).toBe('queued');
  });

  test('waits, then 204 when nothing is queued', async () => {
    const { app, runners } = buildApp();
    const { token } = await addRunner(runners);
    const started = Date.now();
    const resp = await claim(app, token, 60);
    expect(resp.status).toBe(204);
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
  });

  test('waits no longer than the cap', async () => {
    const { app, runners } = buildApp();
    const { token } = await addRunner(runners);
    const started = Date.now();
    await claim(app, token, 999999);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test('picks up a job queued during the wait', async () => {
    const { app, runners, jobs } = buildApp();
    const { token } = await addRunner(runners);
    const pending = claim(app, token, 200);
    setTimeout(() => addJob(jobs), 30);
    const resp = await pending;
    expect(resp.status).toBe(200);
  });

  test('two concurrent claims of one job: exactly one wins', async () => {
    const { app, runners, jobs } = buildApp();
    const a = await addRunner(runners);
    const b = await addRunner(runners);
    await addJob(jobs);
    const answers = await Promise.all([claim(app, a.token), claim(app, b.token)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 204]);
  });

  test('a runner is not starved by many older jobs it cannot run', async () => {
    const { app, runners, jobs } = buildApp();
    const { token } = await addRunner(runners);
    for (let i = 0; i < 25; i += 1) await addJob(jobs, { browser: 'firefox', queuedAt: new Date(Date.UTC(2026, 11, 19, 10, i)) });
    const chromium = await addJob(jobs, { queuedAt: new Date(Date.UTC(2026, 11, 19, 11, 0)) });
    const resp = await claim(app, token);
    expect(resp.status).toBe(200);
    expect(resp.body.data.jobId).toBe(chromium.jobId);
  });

  test('a claim whose agent went away leaves later jobs queued', async () => {
    const { app, runners, jobs } = buildApp();
    const { token } = await addRunner(runners);
    const server = app.listen(0);
    const port = server.address().port;
    const controller = new AbortController();
    const pending = fetch(`http://127.0.0.1:${port}/api/v1/agent/jobs/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-runner-token': token },
      body: JSON.stringify({ waitMs: 200 }),
      signal: controller.signal
    }).catch(() => null);
    await new Promise((r) => setTimeout(r, 30));
    controller.abort();
    await pending;
    await new Promise((r) => setTimeout(r, 20));
    await addJob(jobs);
    await new Promise((r) => setTimeout(r, 250));
    server.close();
    expect(jobs.docs[0]).toMatchObject({ status: 'queued', runnerId: null });
  });

  test('a stale running job becomes error before claiming', async () => {
    let clock = new Date('2026-12-19T10:00:00Z');
    const { app, runners, jobs } = buildApp({ now: () => clock });
    const { token } = await addRunner(runners);
    await addJob(jobs, { status: 'running', runnerId: 'RNR-x', lastReportAt: clock });
    clock = new Date('2026-12-19T10:06:00Z');
    await claim(app, token);
    expect(jobs.docs[0].status).toBe('error');
  });
});

describe('step reports and completion', () => {
  async function claimed() {
    const ctx = buildApp();
    const r = await addRunner(ctx.runners);
    const job = await addJob(ctx.jobs);
    await claim(ctx.app, r.token);
    return { ...ctx, ...r, job };
  }

  test('steps append and return cancel false', async () => {
    const { app, token, job, jobs } = await claimed();
    const resp = await request(app).post(`/api/v1/agent/jobs/${job.jobId}/steps`).set(as(token)).send(step(0));
    expect(resp.status).toBe(200);
    expect(resp.body.data).toEqual({ cancel: false });
    expect(jobs.docs[0].toObject().steps).toEqual([step(0)]);
  });

  test('steps return cancel true once a user cancelled', async () => {
    const { app, token, job, jobs } = await claimed();
    jobs.docs[0].cancelRequested = true;
    const resp = await request(app).post(`/api/v1/agent/jobs/${job.jobId}/steps`).set(as(token)).send(step(0));
    expect(resp.body.data).toEqual({ cancel: true });
  });

  test('a failed step carries its error', async () => {
    const { app, token, job, jobs } = await claimed();
    const failed = step(0, { status: 'failed', error: { kind: 'element-not-found', message: 'Could not find A.B within 10 s' } });
    expect((await request(app).post(`/api/v1/agent/jobs/${job.jobId}/steps`).set(as(token)).send(failed)).status).toBe(200);
    expect(jobs.docs[0].steps[0].error.toObject()).toEqual(failed.error);
  });

  test('another runner of the same project is 409', async () => {
    const { app, runners, job } = await claimed();
    const other = await addRunner(runners);
    const resp = await request(app).post(`/api/v1/agent/jobs/${job.jobId}/steps`).set(as(other.token)).send(step(0));
    expect(resp.status).toBe(409);
    expect(resp.body.error).toBe(`${job.jobId} is not running on this runner`);
  });

  test("another project's job id is 409 and nothing is written", async () => {
    const { app, runners, job, jobs } = await claimed();
    const outsider = await addRunner(runners, { projectId: 8 });
    expect((await request(app).post(`/api/v1/agent/jobs/${job.jobId}/steps`).set(as(outsider.token)).send(step(0))).status).toBe(409);
    expect((await request(app).post(`/api/v1/agent/jobs/${job.jobId}/complete`).set(as(outsider.token)).send({ status: 'passed' })).status).toBe(409);
    expect(jobs.docs[0]).toMatchObject({ status: 'running' });
    expect(jobs.docs[0].steps).toHaveLength(0);
  });

  test('an invalid step body is 400', async () => {
    const { app, token, job } = await claimed();
    for (const bad of [{}, step(-1), step(0, { status: 'skipped' }), step(0, { summary: 'x'.repeat(501) }), step(0, { durationMs: -1 }), step(0, { error: 'x' })]) {
      expect((await request(app).post(`/api/v1/agent/jobs/${job.jobId}/steps`).set(as(token)).send(bad)).status).toBe(400);
    }
  });

  test('complete sets status, error, evidence and finishedAt', async () => {
    const { app, token, job, jobs } = await claimed();
    const resp = await request(app)
      .post(`/api/v1/agent/jobs/${job.jobId}/complete`)
      .set(as(token))
      .send({ status: 'failed', error: { kind: 'assertion', message: 'nope' }, evidence: [{ kind: 'screenshot', name: 'failure-1.png', contentType: 'image/png', bytes: 1234 }] });
    expect(resp.status).toBe(200);
    expect(resp.body.data).toMatchObject({ status: 'failed', error: { kind: 'assertion', message: 'nope' } });
    expect(resp.body.data.evidence).toEqual([{ kind: 'screenshot', name: 'failure-1.png', contentType: 'image/png', bytes: 1234 }]);
    expect(jobs.docs[0].finishedAt).toBeInstanceOf(Date);
    expect((await request(app).post(`/api/v1/agent/jobs/${job.jobId}/steps`).set(as(token)).send(step(0))).status).toBe(409);
  });

  test('complete rejects an unknown status and bad evidence', async () => {
    const { app, token, job } = await claimed();
    const send = (body) => request(app).post(`/api/v1/agent/jobs/${job.jobId}/complete`).set(as(token)).send(body);
    expect((await send({ status: 'running' })).status).toBe(400);
    expect((await send({ status: 'passed', evidence: [{ kind: 'video' }] })).status).toBe(400);
    expect((await send({ status: 'passed', evidence: Array(21).fill({ kind: 'screenshot', name: 'a.png', contentType: 'image/png', bytes: 1 }) })).status).toBe(400);
  });

  test('a cancelled job ends cancelled whatever the agent says, unless error', async () => {
    const a = await claimed();
    a.jobs.docs[0].cancelRequested = true;
    const resp = await request(a.app).post(`/api/v1/agent/jobs/${a.job.jobId}/complete`).set(as(a.token)).send({ status: 'passed' });
    expect(resp.body.data.status).toBe('cancelled');

    const b = await claimed();
    b.jobs.docs[0].cancelRequested = true;
    const resp2 = await request(b.app).post(`/api/v1/agent/jobs/${b.job.jobId}/complete`).set(as(b.token)).send({ status: 'error', error: { kind: 'error', message: 'browser crashed' } });
    expect(resp2.body.data.status).toBe('error');
  });

  test('reports after the stale rule fired are 409', async () => {
    let clock = new Date('2026-12-19T10:00:00Z');
    const ctx = buildApp({ now: () => clock });
    const { token } = await addRunner(ctx.runners);
    const job = await addJob(ctx.jobs);
    await claim(ctx.app, token);
    clock = new Date('2026-12-19T10:06:00Z');
    await claim(ctx.app, token); // any claim sweeps stale jobs
    expect((await request(ctx.app).post(`/api/v1/agent/jobs/${job.jobId}/steps`).set(as(token)).send(step(0))).status).toBe(409);
  });
});

describe('the job’s environment secrets (AM-16)', () => {
  const ENV_ID = '65a1b2c3d4e5f60718293a4b';
  const seal = (projectId, name, value) => ({ name, value: encryptSecret(value, secretContext(projectId, ENV_ID, name)), updatedAt: new Date(), updatedBy: 'u' });
  const secretsOf = (app, token, jobId) => request(app).post(`/api/v1/agent/jobs/${jobId}/secrets`).set(as(token)).send({});

  async function setup() {
    const ctx = buildApp();
    await ctx.settings.create({ projectId: 7, environmentId: ENV_ID, rev: 1, secrets: [seal(7, 'loginPassword', 'pa<ss'), seal(7, 'other', 'x')] });
    const me = await addRunner(ctx.runners);
    const job = await addJob(ctx.jobs, { environmentId: ENV_ID, environmentName: 'Staging', secretNames: ['loginPassword'] });
    return { ...ctx, me, job };
  }

  test('claim tells the agent which secrets to fetch', async () => {
    const { app, me } = await setup();
    const resp = await claim(app, me.token);
    expect(resp.body.data.secretNames).toEqual(['loginPassword']);
  });

  test('the runner running the job gets exactly the names it needs, decrypted', async () => {
    const { app, me, job } = await setup();
    await claim(app, me.token);
    const resp = await secretsOf(app, me.token, job.jobId);
    expect(resp.status).toBe(200);
    expect(resp.body.data.secrets).toEqual([{ name: 'loginPassword', value: 'pa<ss' }]);
  });

  test('a queued job, another runner’s job, another project’s runner and a finished job are all 409', async () => {
    const { app, runners, me, job } = await setup();
    expect((await secretsOf(app, me.token, job.jobId)).status).toBe(409);
    const other = await addRunner(runners);
    const stranger = await addRunner(runners, { projectId: 8 });
    await claim(app, me.token);
    expect((await secretsOf(app, other.token, job.jobId)).status).toBe(409);
    expect((await secretsOf(app, stranger.token, job.jobId)).status).toBe(409);
    await request(app).post(`/api/v1/agent/jobs/${job.jobId}/complete`).set(as(me.token)).send({ status: 'passed' });
    const after = await secretsOf(app, me.token, job.jobId);
    expect(after.status).toBe(409);
    expect(after.text).not.toContain('pa<ss');
  });

  test('an environment protected after the job was queued releases nothing (review fix)', async () => {
    const { app, settings, me, job } = await setup();
    await claim(app, me.token);
    await settings.findOneAndUpdate({ projectId: 7, environmentId: ENV_ID }, { protected: true });
    const resp = await secretsOf(app, me.token, job.jobId);
    expect(resp.status).toBe(409);
    expect(resp.body.error).toBe('Staging was protected after this job was queued; queue it again');
    expect(resp.text).not.toContain('pa<ss');
  });

  test('a job queued while the environment was protected still gets its secrets', async () => {
    const { app, settings, jobs, me } = await setup();
    await settings.findOneAndUpdate({ projectId: 7, environmentId: ENV_ID }, { protected: true });
    const protectedJob = await addJob(jobs, { environmentId: ENV_ID, environmentName: 'Staging', secretNames: ['loginPassword'], protectedAtQueue: true, queuedAt: new Date(Date.now() - 60000) });
    await claim(app, me.token);
    expect((await secretsOf(app, me.token, protectedJob.jobId)).body.data.secrets).toEqual([{ name: 'loginPassword', value: 'pa<ss' }]);
  });

  test('a secret deleted since queueing is left out', async () => {
    const { app, settings, me, job } = await setup();
    await claim(app, me.token);
    await settings.findOneAndUpdate({ projectId: 7, environmentId: ENV_ID }, { secrets: [] });
    expect((await secretsOf(app, me.token, job.jobId)).body.data.secrets).toEqual([]);
  });

  test('a job with no environment has nothing to fetch', async () => {
    const { app, runners, jobs } = buildApp();
    const me = await addRunner(runners);
    const job = await addJob(jobs);
    await claim(app, me.token);
    const resp = await secretsOf(app, me.token, job.jobId);
    expect(resp.status).toBe(200);
    expect(resp.body.data.secrets).toEqual([]);
  });

  test('a value that cannot be opened is a 500 naming the secret, never a value', async () => {
    const { app, settings, me, job } = await setup();
    await claim(app, me.token);
    const wrong = { name: 'loginPassword', value: encryptSecret('pa<ss', 'some:other:context'), updatedAt: new Date(), updatedBy: 'u' };
    await settings.findOneAndUpdate({ projectId: 7, environmentId: ENV_ID }, { secrets: [wrong] });
    const resp = await secretsOf(app, me.token, job.jobId);
    expect(resp.status).toBe(500);
    expect(resp.body.error).toBe('The secret loginPassword could not be opened');
    expect(resp.text).not.toContain('pa<ss');
  });
});

describe('a finished stored test waits to be published (RS-01 outbox)', () => {
  async function claimedJob(fields = {}) {
    const nudges = [];
    const ctx = buildApp({ onFinished: () => nudges.push('nudge') });
    const r = await addRunner(ctx.runners);
    const job = await addJob(ctx.jobs, fields);
    await claim(ctx.app, r.token);
    const complete = (body) => request(ctx.app).post(`/api/v1/agent/jobs/${job.jobId}/complete`).set(as(r.token)).send(body);
    return { ...ctx, job, complete, nudges };
  }

  test('completing a stored-test job marks its result pending and nudges the publisher', async () => {
    const { jobs, complete, nudges } = await claimedJob({ testCaseId: 'TC-1', automationVersion: 2 });
    expect((await complete({ status: 'passed' })).status).toBe(200);
    expect(jobs.docs[0].resultState).toBe('pending');
    expect(nudges).toEqual(['nudge']);
  });

  test('a job cancelled while running records nothing: a No Run would replace the case’s last verdict', async () => {
    const { jobs, complete, nudges } = await claimedJob({ testCaseId: 'TC-1', automationVersion: 2 });
    jobs.docs[0].cancelRequested = true;
    expect((await complete({ status: 'passed' })).body.data.status).toBe('cancelled');
    expect(jobs.docs[0].resultState).toBeUndefined();
    expect(nudges).toEqual([]);
  });

  test('an inline job has no result to publish', async () => {
    const { jobs, complete } = await claimedJob();
    await complete({ status: 'passed' });
    expect(jobs.docs[0].resultState).toBeUndefined();
  });

  test('a stored-test job that went stale is pending; an inline one is not', async () => {
    let clock = new Date('2026-12-19T10:00:00Z');
    const { app, runners, jobs } = buildApp({ now: () => clock });
    const { token } = await addRunner(runners);
    await addJob(jobs, { status: 'running', runnerId: 'RNR-x', lastReportAt: clock, testCaseId: 'TC-1', automationVersion: 1 });
    await addJob(jobs, { status: 'running', runnerId: 'RNR-x', lastReportAt: clock });
    clock = new Date('2026-12-19T10:06:00Z');
    await claim(app, token);
    expect(jobs.docs.map((d) => [d.status, d.resultState])).toEqual([['error', 'pending'], ['error', undefined]]);
  });
});

// RC-01 / RC-05: record jobs go to the one runner the user picked, report the
// steps they record, and complete with the recording (base64 JSON).
describe('record jobs', () => {
  const recordFields = (runnerId) => ({
    kind: 'record',
    targetRunnerId: runnerId,
    testCaseId: 'TC-1',
    record: { application: 'web-shop', url: 'https://shop.test', insertAfter: 1, baseVersion: 2 }
  });
  const encode = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
  const recording = () => ({
    spec: { spec: 'srckube/v1', testCase: 'TC-1', application: 'web-shop', steps: [{ open: { url: '${env.baseUrl}/login' } }, { click: { element: 'Login.SignIn' } }] },
    newElements: [{ page: 'Login', name: 'SignIn', locators: [{ strategy: 'role', value: 'button', name: 'Sign in' }] }],
    samples: [{ column: 'email', value: 'ann@example.com < 3' }],
    notes: ['not recorded yet: dialog'],
    fragile: []
  });

  test('only the target runner can claim a record job; other runners still get run jobs', async () => {
    const { app, runners, jobs } = buildApp();
    const { runner: mine, token: myToken } = await addRunner(runners);
    const { token: otherToken } = await addRunner(runners);
    await addJob(jobs, { ...recordFields(mine.runnerId), queuedAt: new Date(Date.now() - 1000) });
    await addJob(jobs);
    const other = await claim(app, otherToken);
    expect(other.status).toBe(200);
    expect(other.body.data.kind).toBe('run');
    const own = await claim(app, myToken);
    expect(own.body.data).toMatchObject({ kind: 'record', testCaseId: 'TC-1', record: { application: 'web-shop', url: 'https://shop.test', insertAfter: 1, baseVersion: 2 } });
  });

  test('a record job aimed at another runner is never handed out', async () => {
    const { app, runners, jobs } = buildApp();
    const { token } = await addRunner(runners);
    await addJob(jobs, recordFields('RNR-999'));
    expect((await claim(app, token)).status).toBe(204);
  });

  test('progress lines are kept (at most 500), keep the job alive, and answer stop and cancel', async () => {
    let t = new Date('2026-12-26T10:00:00Z');
    const { app, runners, jobs } = buildApp({ now: () => t });
    const { runner, token } = await addRunner(runners);
    const job = await addJob(jobs, recordFields(runner.runnerId));
    await claim(app, token);
    t = new Date('2026-12-26T10:04:00Z');
    const first = await request(app).post(`/api/v1/agent/jobs/${job.jobId}/recording`).set(as(token)).send({ lines: ['1. Open ${env.baseUrl}/login', '2. Click Login.SignIn'] });
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({ stop: false, cancel: false });
    let stored = jobs.docs.find((d) => d.jobId === job.jobId);
    expect(Array.from(stored.recordedLines)).toEqual(['1. Open ${env.baseUrl}/login', '2. Click Login.SignIn']);
    expect(stored.lastReportAt.toISOString()).toBe('2026-12-26T10:04:00.000Z');
    await request(app).post(`/api/v1/agent/jobs/${job.jobId}/recording`).set(as(token)).send({ lines: Array.from({ length: 50 }, (_v, i) => `l${i}`) });
    for (let i = 0; i < 10; i += 1) await request(app).post(`/api/v1/agent/jobs/${job.jobId}/recording`).set(as(token)).send({ lines: Array.from({ length: 50 }, (_v, j) => `m${i}-${j}`) });
    stored = jobs.docs.find((d) => d.jobId === job.jobId);
    expect(stored.recordedLines).toHaveLength(500);
    expect(stored.recordedLines[499]).toBe('m9-49');
    stored.stopRequested = true;
    const stop = await request(app).post(`/api/v1/agent/jobs/${job.jobId}/recording`).set(as(token)).send({});
    expect(stop.body.data).toEqual({ stop: true, cancel: false });
  });

  test('progress is refused for bad lines, for run jobs and for another runner', async () => {
    const { app, runners, jobs } = buildApp();
    const { runner, token } = await addRunner(runners);
    const { token: otherToken } = await addRunner(runners);
    const job = await addJob(jobs, recordFields(runner.runnerId));
    await claim(app, token);
    expect((await request(app).post(`/api/v1/agent/jobs/${job.jobId}/recording`).set(as(token)).send({ lines: 'x' })).status).toBe(400);
    expect((await request(app).post(`/api/v1/agent/jobs/${job.jobId}/recording`).set(as(token)).send({ lines: ['x'.repeat(501)] })).status).toBe(400);
    expect((await request(app).post(`/api/v1/agent/jobs/${job.jobId}/recording`).set(as(otherToken)).send({ lines: [] })).status).toBe(409);
    const run = await addJob(jobs);
    await claim(app, otherToken);
    expect((await request(app).post(`/api/v1/agent/jobs/${run.jobId}/recording`).set(as(otherToken)).send({ lines: [] })).status).toBe(409);
  });

  test('completes with the decoded recording, typed text intact, and never as a test result', async () => {
    const onFinished = jest.fn();
    const { app, runners, jobs } = buildApp({ onFinished });
    const { runner, token } = await addRunner(runners);
    const job = await addJob(jobs, recordFields(runner.runnerId));
    await claim(app, token);
    const resp = await request(app).post(`/api/v1/agent/jobs/${job.jobId}/complete`).set(as(token)).send({ status: 'passed', recordingBase64: encode(recording()) });
    expect(resp.status).toBe(200);
    const stored = jobs.docs.find((d) => d.jobId === job.jobId);
    expect(stored.status).toBe('passed');
    expect(stored.recording).toEqual(recording());
    expect(stored.resultState).toBeUndefined();
    expect(onFinished).not.toHaveBeenCalled();
  });

  test.each([
    ['no recording', {}, /recording/],
    ['not base64 JSON', { recordingBase64: 'not json!' }, /recording/],
    ['an invalid spec', { recordingBase64: encode({ ...recording(), spec: { spec: 'srckube/v1', steps: [{ bogus: {} }] } }) }, /spec/],
    ['a bad element name', { recordingBase64: encode({ ...recording(), newElements: [{ page: 'Log in', name: 'X', locators: [{ strategy: 'css', value: '#x' }] }] }) }, /newElements/],
    ['an element without locators', { recordingBase64: encode({ ...recording(), newElements: [{ page: 'Login', name: 'X', locators: [] }] }) }, /newElements/],
    ['a bad column', { recordingBase64: encode({ ...recording(), samples: [{ column: 'e-mail', value: 'x' }] }) }, /samples/]
  ])('a passed record job with %s is 400', async (_label, body, message) => {
    const { app, runners, jobs } = buildApp();
    const { runner, token } = await addRunner(runners);
    const job = await addJob(jobs, recordFields(runner.runnerId));
    await claim(app, token);
    const resp = await request(app).post(`/api/v1/agent/jobs/${job.jobId}/complete`).set(as(token)).send({ status: 'passed', ...body });
    expect(resp.status).toBe(400);
    expect(resp.body.error).toMatch(message);
  });

  test('an errored record job needs no recording; a cancelled one keeps none', async () => {
    const { app, runners, jobs } = buildApp();
    const { runner, token } = await addRunner(runners);
    const a = await addJob(jobs, recordFields(runner.runnerId));
    await claim(app, token);
    const err = await request(app).post(`/api/v1/agent/jobs/${a.jobId}/complete`).set(as(token)).send({ status: 'error', error: { kind: 'error', message: 'Step 1 could not be replayed: timeout' } });
    expect(err.status).toBe(200);
    const b = await addJob(jobs, recordFields(runner.runnerId));
    await claim(app, token);
    jobs.docs.find((d) => d.jobId === b.jobId).cancelRequested = true;
    await request(app).post(`/api/v1/agent/jobs/${b.jobId}/complete`).set(as(token)).send({ status: 'passed', recordingBase64: encode(recording()) });
    const stored = jobs.docs.find((d) => d.jobId === b.jobId);
    expect(stored.status).toBe('cancelled');
    expect(stored.recording).toBeUndefined();
  });

  test('a record job whose runner went quiet expires without a test result', async () => {
    let t = new Date('2026-12-26T10:00:00Z');
    const { app, runners, jobs } = buildApp({ now: () => t });
    const { runner, token } = await addRunner(runners);
    const job = await addJob(jobs, recordFields(runner.runnerId));
    await claim(app, token);
    t = new Date('2026-12-26T10:30:00Z');
    await claim(app, token);
    const stored = jobs.docs.find((d) => d.jobId === job.jobId);
    expect(stored.status).toBe('error');
    expect(stored.resultState).toBeUndefined();
  });

  test('an agent that does not say it can record never gets a record job (review I1)', async () => {
    const { app, runners, jobs } = buildApp();
    const { runner, token } = await addRunner(runners);
    await addJob(jobs, recordFields(runner.runnerId));
    const old = await request(app).post('/api/v1/agent/jobs/claim').set(as(token)).send({ waitMs: 0 });
    expect(old.status).toBe(204);
    expect((await claim(app, token, 0, ['run'])).status).toBe(204);
    expect((await claim(app, token)).body.data.kind).toBe('record');
  });

  test('a recording for another test case or application than its job is refused (review #6)', async () => {
    const { app, runners, jobs } = buildApp();
    const { runner, token } = await addRunner(runners);
    const job = await addJob(jobs, recordFields(runner.runnerId));
    await claim(app, token);
    const wrongCase = { ...recording(), spec: { ...recording().spec, testCase: 'TC-99' } };
    const r1 = await request(app).post(`/api/v1/agent/jobs/${job.jobId}/complete`).set(as(token)).send({ status: 'passed', recordingBase64: encode(wrongCase) });
    expect(r1.status).toBe(400);
    expect(r1.body.error).toMatch(/TC-1/);
    const wrongApp = { ...recording(), spec: { ...recording().spec, application: 'other' } };
    const r2 = await request(app).post(`/api/v1/agent/jobs/${job.jobId}/complete`).set(as(token)).send({ status: 'passed', recordingBase64: encode(wrongApp) });
    expect(r2.status).toBe(400);
  });

  test('a personal runner takes only its own record jobs: never a run job, so never a run\u2019s secrets (RC-01, AM-06)', async () => {
    const { app, runners, jobs } = buildApp();
    const { runner, token } = await addRunner(runners);
    runners.docs.find((d) => d.runnerId === runner.runnerId).personal = true;
    await addJob(jobs, { queuedAt: new Date(Date.now() - 5000) });
    await addJob(jobs, recordFields(runner.runnerId));
    const first = await claim(app, token);
    expect(first.body.data.kind).toBe('record');
    expect((await claim(app, token)).status).toBe(204);
  });

  test('the claim carries headed, viewport and locale when the job sets them (PB-04)', async () => {
    const { app, runners, jobs } = buildApp();
    const { token } = await addRunner(runners);
    await addJob(jobs, { headed: true, viewport: { width: 1280, height: 720 }, locale: 'de-DE' });
    const resp = await claim(app, token);
    expect(resp.body.data).toMatchObject({ headed: true, viewport: { width: 1280, height: 720 }, locale: 'de-DE' });
  });
});

