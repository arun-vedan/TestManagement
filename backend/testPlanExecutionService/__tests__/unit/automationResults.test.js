// RS-02: reading a test case's automated results across runs. Pure functions;
// the route itself is proven live (orchestratorService/__tests__/results.api.test.js).
const { parseQuery, buildPipeline, toResult } = require('../../lib/automationResults');

describe('parseQuery', () => {
  it('accepts a test case id and defaults the limit to 20', () => {
    expect(parseQuery({ testCaseId: 'TC-12' })).toEqual({ testCaseId: 'TC-12', limit: 20 });
  });

  it('refuses anything that is not a test case id', () => {
    for (const bad of [undefined, 'x', 'TC-', 'TC-1x', ['TC-1'], { $ne: 1 }]) {
      expect(parseQuery({ testCaseId: bad })).toEqual({ error: 'testCaseId must be a test case id such as TC-12' });
    }
  });

  it('keeps a limit between 1 and 100 and replaces anything else with 20', () => {
    expect(parseQuery({ testCaseId: 'TC-1', limit: '5' }).limit).toBe(5);
    expect(parseQuery({ testCaseId: 'TC-1', limit: '100' }).limit).toBe(100);
    for (const bad of ['0', '101', 'abc', '-3', '2.5']) expect(parseQuery({ testCaseId: 'TC-1', limit: bad }).limit).toBe(20);
  });
});

describe('buildPipeline', () => {
  const pipeline = buildPipeline(7, 'TC-12', 20);

  it('starts scoped to the project and the test case, before unwinding', () => {
    expect(pipeline[0]).toEqual({ $match: { projectId: 7, 'TestCases.TestCaseId': 'TC-12' } });
  });

  it('keeps only that case\'s automated rows after unwinding', () => {
    expect(pipeline[1]).toEqual({ $unwind: '$TestCases' });
    expect(pipeline[2]).toEqual({ $match: { 'TestCases.TestCaseId': 'TC-12', 'TestCases.automationJobId': { $exists: true } } });
  });

  it('puts the newest first and limits', () => {
    expect(pipeline[3]).toEqual({ $sort: { 'TestCases.finishedAt': -1, 'TestCases.startedAt': -1, _id: -1 } });
    expect(pipeline[4]).toEqual({ $limit: 20 });
  });
});

describe('toResult', () => {
  it('maps a run and its row to one result', () => {
    const doc = {
      _id: 'abc123',
      TestExecutionId: 'Run-9',
      source: 'automation',
      TestCases: {
        TestCaseId: 'TC-12',
        TestStatus: 'Fail',
        automationJobId: 'JOB-4',
        automationVersion: 3,
        environmentName: 'Staging',
        runnerId: 'RUN-1',
        browser: 'chromium',
        startedAt: '2026-12-25T10:00:00.000Z',
        finishedAt: '2026-12-25T10:00:04.000Z',
        durationMs: 4000,
        errorMessage: 'Home.Banner is not visible',
        automationSteps: [{ index: 0, keyword: 'open', summary: 'Open /', status: 'passed', durationMs: 10 }],
        TestSteps: [{ secret: 'not returned' }]
      }
    };
    expect(toResult(doc)).toEqual({
      runId: 'abc123',
      runName: 'Run-9',
      source: 'automation',
      testCaseId: 'TC-12',
      status: 'Fail',
      automationJobId: 'JOB-4',
      automationVersion: 3,
      environmentName: 'Staging',
      runnerId: 'RUN-1',
      browser: 'chromium',
      startedAt: '2026-12-25T10:00:00.000Z',
      finishedAt: '2026-12-25T10:00:04.000Z',
      durationMs: 4000,
      errorMessage: 'Home.Banner is not visible',
      automationSteps: [{ index: 0, keyword: 'open', summary: 'Open /', status: 'passed', durationMs: 10 }],
      iterationIndex: 0
    });
  });

  it('gives an empty step list when the row has none', () => {
    expect(toResult({ _id: 'x', TestExecutionId: 'Run-1', TestCases: { TestCaseId: 'TC-1', automationJobId: 'JOB-1' } }).automationSteps).toEqual([]);
  });
});

describe('toResult iterations (PB-06)', () => {
  it('names the iteration and its data values when the row is one', () => {
    const doc = { _id: 'r', TestExecutionId: 'Run-2', TestCases: { TestCaseId: 'TC-1', iterationIndex: 2, iterationValues: { email: 'cy@example.com' } } };
    expect(toResult(doc)).toMatchObject({ iterationIndex: 2, iterationValues: { email: 'cy@example.com' } });
  });
  it('a plain row is iteration 0 with no values', () => {
    const out = toResult({ _id: 'r', TestExecutionId: 'Run-2', TestCases: { TestCaseId: 'TC-1' } });
    expect(out.iterationIndex).toBe(0);
    expect(out.iterationValues).toBeUndefined();
  });
});
