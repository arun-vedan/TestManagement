// The Run panel's "Record results in" picker: the runs that hold a test case.
const { parseQuery, buildPipeline, toRun } = require('../../lib/runsForCase');

describe('runs for a case', () => {
  test('needs a test case id; limit defaults to 20 and stays within 1–50', () => {
    expect(parseQuery({ testCaseId: 'x' }).error).toMatch(/TC-12/);
    expect(parseQuery({ testCaseId: 'TC-4' })).toEqual({ testCaseId: 'TC-4', limit: 20 });
    expect(parseQuery({ testCaseId: 'TC-4', limit: '500' }).limit).toBe(20);
  });

  test('matches the project and the case, newest first, keeping only that case’s iterations', () => {
    const p = buildPipeline(7, 'TC-4', 20);
    // Review I2: automation's own runs are left out before the limit, so manual runs stay listed.
    expect(p[0]).toEqual({ $match: { projectId: 7, 'TestCases.TestCaseId': 'TC-4', source: { $ne: 'automation' } } });
    expect(p).toContainEqual({ $sort: { createdAt: -1, _id: -1 } });
    expect(p).toContainEqual({ $limit: 20 });
  });

  test('a run reads as id, name, source and the case’s iteration numbers', () => {
    expect(toRun({ _id: 'r1', TestExecutionId: 'Run-41', source: 'ui', createdAt: 'd', TestCases: [{ TestCaseId: 'TC-4', iterationIndex: 1 }, { TestCaseId: 'TC-4' }] })).toEqual({
      runId: 'r1',
      runName: 'Run-41',
      source: 'ui',
      createdAt: 'd',
      iterations: [0, 1]
    });
  });
});
