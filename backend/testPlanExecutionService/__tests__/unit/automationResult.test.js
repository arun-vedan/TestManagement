// RS-01 / RS-02: how a finished automated job becomes a run's row. Pure
// functions, no database: the consumer that saves them is proven live.
const { toAutomationRow, shouldApply, validateEvent, STATUS_MAP } = require('../../lib/automationResult');

const event = (extra = {}) => ({
  jobId: 'JOB-7',
  projectId: 3,
  testCaseId: 'TC-12',
  testCaseSummary: 'Log in',
  automationVersion: 2,
  status: 'failed',
  startedAt: '2026-12-24T10:00:00.000Z',
  finishedAt: '2026-12-24T10:00:04.000Z',
  durationMs: 4000,
  error: { kind: 'assertion', message: 'Expected Dashboard' },
  steps: [
    { index: 0, keyword: 'open', summary: 'open /login', status: 'passed', durationMs: 900 },
    { index: 1, keyword: 'expect', summary: 'expect Dashboard visible', status: 'failed', durationMs: 3100, error: { kind: 'assertion', message: 'Expected Dashboard' } }
  ],
  evidence: [{ kind: 'screenshot', name: 'step-2.png' }],
  runnerId: 'RNR-4',
  browser: 'chromium',
  environmentName: 'Staging',
  createdBy: 'user-sub',
  ...extra
});

describe('toAutomationRow', () => {
  test('maps job statuses onto the run vocabulary', () => {
    expect(STATUS_MAP).toEqual({ passed: 'Pass', failed: 'Fail', error: 'Blocked', cancelled: 'No Run' });
    for (const [status, expected] of Object.entries(STATUS_MAP)) expect(toAutomationRow(event({ status })).TestStatus).toBe(expected);
  });

  test('binds the row to the test case, job, version, runner and environment', () => {
    const row = toAutomationRow(event());
    expect(row).toMatchObject({
      TestCaseId: 'TC-12',
      TestCaseSummary: 'Log in',
      iterationIndex: 0,
      automationJobId: 'JOB-7',
      automationVersion: 2,
      runnerId: 'RNR-4',
      browser: 'chromium',
      environmentName: 'Staging',
      durationMs: 4000,
      errorMessage: 'Expected Dashboard',
      updatedBy: 'user-sub'
    });
    expect(row.startedAt).toEqual(new Date('2026-12-24T10:00:00.000Z'));
    expect(row.finishedAt).toEqual(new Date('2026-12-24T10:00:04.000Z'));
  });

  test('keeps every step with its status, duration and error', () => {
    expect(toAutomationRow(event()).automationSteps).toEqual([
      { index: 0, keyword: 'open', summary: 'open /login', status: 'passed', durationMs: 900 },
      { index: 1, keyword: 'expect', summary: 'expect Dashboard visible', status: 'failed', durationMs: 3100, errorMessage: 'Expected Dashboard' }
    ]);
  });

  test('keeps evidence names, nothing else', () => {
    expect(toAutomationRow(event({ evidence: [{ kind: 'screenshot', name: 'a.png', bytes: 9 }] })).evidence).toEqual([{ kind: 'screenshot', name: 'a.png' }]);
  });

  test('a row of its own run carries an empty manual step list, so first open does not enrich it', () => {
    expect(toAutomationRow(event(), { ownRun: true }).TestSteps).toEqual([]);
    expect(toAutomationRow(event()).TestSteps).toBeUndefined();
  });

  test('a passed job has no error message', () => {
    expect(toAutomationRow(event({ status: 'passed', error: undefined })).errorMessage).toBeUndefined();
  });
});

describe('shouldApply', () => {
  test('an empty row takes the result', () => {
    expect(shouldApply({ TestCaseId: 'TC-12' }, event())).toBe(true);
  });
  test('the same job is not written twice', () => {
    expect(shouldApply({ automationJobId: 'JOB-7', finishedAt: new Date(0) }, event())).toBe(false);
  });
  test('an older result does not replace a newer one', () => {
    expect(shouldApply({ automationJobId: 'JOB-9', finishedAt: new Date('2026-12-24T11:00:00Z') }, event())).toBe(false);
  });
  test('a newer result replaces an older one', () => {
    expect(shouldApply({ automationJobId: 'JOB-5', finishedAt: new Date('2026-12-24T09:00:00Z') }, event())).toBe(true);
  });
});

describe('validateEvent', () => {
  test('a complete event is valid', () => expect(validateEvent(event())).toBeNull());
  test.each(['projectId', 'jobId', 'testCaseId', 'status', 'finishedAt'])('%s is required', (field) => {
    expect(validateEvent(event({ [field]: undefined }))).toMatch(field);
  });
  test('an unknown status is refused', () => expect(validateEvent(event({ status: 'queued' }))).toMatch(/status/));
  test('a named run must be an id', () => expect(validateEvent(event({ testExecutionId: 'Run-3' }))).toMatch(/testExecutionId/));
});
