// RS-01: the outbox. A finished stored-test job is 'pending' until Redis
// accepts its automation-result event; publishPending() retries until then.
const Job = require('../../models/job');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');
const { loginJob } = require('../../testHelpers/fixtures');
const { resultEvent, createResultPublisher } = require('../../lib/results');

let seq = 0;
async function finishedJob(jobs, over = {}) {
  seq += 1;
  return jobs.create({
    ...loginJob(),
    env: [{ name: 'baseUrl', value: 'http://staging.invalid' }],
    data: [{ name: 'password', value: 'data-value-not-for-events' }],
    id: seq,
    jobId: `JOB-${seq}`,
    projectId: 7,
    status: 'failed',
    testCaseId: 'TC-1',
    testCaseSummary: 'Log in',
    automationVersion: 2,
    runnerId: 'RNR-3',
    environmentId: '65a1b2c3d4e5f60718293a4b',
    environmentName: 'Staging',
    environmentNumericId: 4,
    startedAt: new Date('2026-12-24T10:00:00Z'),
    finishedAt: new Date('2026-12-24T10:00:05Z'),
    steps: [
      { index: 0, keyword: 'open', summary: 'Open /login', status: 'passed', durationMs: 900 },
      { index: 1, keyword: 'expect', summary: 'Expect Home.Banner visible', status: 'failed', durationMs: 4000, error: { kind: 'assertion', message: 'not visible' } }
    ],
    error: { kind: 'assertion', message: 'not visible' },
    evidence: [{ kind: 'screenshot', name: 'failure-1.png', contentType: 'image/png', bytes: 10 }],
    resultState: 'pending',
    createdBy: 'user-sub',
    ...over
  });
}

describe('resultEvent', () => {
  test('carries the result and its binding', async () => {
    const job = await finishedJob(memoryStore(Job));
    expect(resultEvent(job)).toEqual({
      jobId: job.jobId,
      projectId: 7,
      testCaseId: 'TC-1',
      testCaseSummary: 'Log in',
      automationVersion: 2,
      status: 'failed',
      startedAt: '2026-12-24T10:00:00.000Z',
      finishedAt: '2026-12-24T10:00:05.000Z',
      durationMs: 5000,
      error: { kind: 'assertion', message: 'not visible' },
      steps: [
        { index: 0, keyword: 'open', summary: 'Open /login', status: 'passed', durationMs: 900 },
        { index: 1, keyword: 'expect', summary: 'Expect Home.Banner visible', status: 'failed', durationMs: 4000, error: { kind: 'assertion', message: 'not visible' } }
      ],
      evidence: [{ kind: 'screenshot', name: 'failure-1.png' }],
      runnerId: 'RNR-3',
      browser: 'chromium',
      environmentId: '65a1b2c3d4e5f60718293a4b',
      environmentNumericId: 4,
      environmentName: 'Staging',
      createdBy: 'user-sub'
    });
  });

  test('never carries env or data values', async () => {
    const json = JSON.stringify(resultEvent(await finishedJob(memoryStore(Job))));
    expect(json).not.toContain('data-value-not-for-events');
    expect(json).not.toContain('staging.invalid');
  });

  test('names the run when the job named one; a job that never started has no duration', async () => {
    const job = await finishedJob(memoryStore(Job), { testExecutionId: '65a1b2c3d4e5f60718293a50', runName: 'Run-9', startedAt: null });
    expect(resultEvent(job)).toMatchObject({ testExecutionId: '65a1b2c3d4e5f60718293a50' });
    expect(resultEvent(job).durationMs).toBeUndefined();
    expect(resultEvent(job).startedAt).toBeUndefined();
  });
});

describe('publishPending', () => {
  const at = new Date('2026-12-24T12:00:00Z');

  test('publishes oldest first and marks each published', async () => {
    const jobs = memoryStore(Job);
    await finishedJob(jobs, { finishedAt: new Date('2026-12-24T10:05:00Z') });
    await finishedJob(jobs, { finishedAt: new Date('2026-12-24T10:01:00Z') });
    await finishedJob(jobs, { resultState: 'published' });
    await finishedJob(jobs, { resultState: undefined, testCaseId: undefined });
    const sent = [];
    const publisher = createResultPublisher({ Job: jobs, publish: async (stream, e) => (sent.push([stream, e.jobId]), '1-0'), now: () => at });
    expect(await publisher.publishPending()).toEqual({ published: 2, failed: false });
    expect(sent).toEqual([['automation-result', jobs.docs[1].jobId], ['automation-result', jobs.docs[0].jobId]]);
    expect(jobs.docs.slice(0, 2).map((d) => [d.resultState, d.resultPublishedAt])).toEqual([['published', at], ['published', at]]);
  });

  test('when Redis refuses, the job stays pending, the attempt is counted, and the pass stops', async () => {
    const jobs = memoryStore(Job);
    await finishedJob(jobs);
    await finishedJob(jobs);
    let calls = 0;
    const publisher = createResultPublisher({ Job: jobs, publish: async () => (calls += 1, null), now: () => at });
    expect(await publisher.publishPending()).toEqual({ published: 0, failed: true });
    expect(calls).toBe(1);
    expect(jobs.docs.map((d) => [d.resultState, d.resultAttempts])).toEqual([['pending', 1], ['pending', 0]]);
  });

  test('takes at most the limit in one pass', async () => {
    const jobs = memoryStore(Job);
    for (let i = 0; i < 3; i += 1) await finishedJob(jobs);
    const publisher = createResultPublisher({ Job: jobs, publish: async () => '1-0', now: () => at });
    expect((await publisher.publishPending(2)).published).toBe(2);
    expect(jobs.docs.filter((d) => d.resultState === 'pending')).toHaveLength(1);
  });

  test('nudge runs a pass and never rejects', async () => {
    const jobs = memoryStore(Job);
    await finishedJob(jobs);
    const publisher = createResultPublisher({ Job: jobs, publish: async () => { throw new Error('boom'); }, now: () => at });
    await expect(publisher.nudge()).resolves.toBeUndefined();
    expect(jobs.docs[0].resultState).toBe('pending');
  });
});

// PB-06: an iteration's event names its batch, its row number and the row's
// values (dataset content, shown on the run as manual iterations are). The
// job's own data list still never travels.
describe('iteration events (PB-06)', () => {
  test('carry batchId, iterationIndex and iterationValues, and still no data or env', async () => {
    const jobs = memoryStore(Job);
    const job = await finishedJob(jobs, { batchId: 'BAT-9', iterationIndex: 2, iterationValues: [{ name: 'email', value: 'cy@example.com' }] });
    const event = resultEvent(job);
    expect(event).toMatchObject({ batchId: 'BAT-9', iterationIndex: 2, iterationValues: [{ name: 'email', value: 'cy@example.com' }] });
    expect(JSON.stringify(event)).not.toContain('data-value-not-for-events');
    expect(JSON.stringify(event)).not.toContain('staging.invalid');
  });

  test('a single job carries none of them', async () => {
    const jobs = memoryStore(Job);
    const event = resultEvent(await finishedJob(jobs));
    expect(event.batchId).toBeUndefined();
    expect(event.iterationIndex).toBeUndefined();
    expect(event.iterationValues).toBeUndefined();
  });
});
