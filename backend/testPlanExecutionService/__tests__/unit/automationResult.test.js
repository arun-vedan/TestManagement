// RS-01 / RS-02: how a finished automated job becomes a run's row. Pure
// functions, no database: the consumer that saves them is proven live.
const { toAutomationRow, rowUpdate, shouldApply, validateEvent, stripAutomationFields, isPermanent, PermanentResultError, STATUS_MAP, AUTOMATION_ROW_FIELDS } = require('../../lib/automationResult');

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
    expect(STATUS_MAP).toEqual({ passed: 'Pass', failed: 'Fail', error: 'Blocked' });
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

describe('rowUpdate: filling a named row again (review: stale fields)', () => {
  test('names every automation field, clearing what this result does not carry', () => {
    const update = rowUpdate(event({ status: 'passed', error: undefined, environmentName: undefined }));
    for (const field of AUTOMATION_ROW_FIELDS) expect(Object.prototype.hasOwnProperty.call(update, field)).toBe(true);
    expect(update.errorMessage).toBeUndefined();
    expect(update.environmentName).toBeUndefined();
    expect(update.TestStatus).toBe('Pass');
  });

  test('never touches the row identity or its manual steps', () => {
    const update = rowUpdate(event());
    expect(update).not.toHaveProperty('TestCaseId');
    expect(update).not.toHaveProperty('iterationIndex');
    expect(update).not.toHaveProperty('TestSteps');
  });
});

describe('cancelled jobs (review: Cancel must not change coverage)', () => {
  test('a cancelled event is refused: cancelled jobs record nothing', () => {
    expect(validateEvent(event({ status: 'cancelled' }))).toMatch(/status/);
  });
});

describe('stripAutomationFields: only the automation stream writes them', () => {
  test('removes run- and row-level automation fields from a client body', () => {
    const body = {
      assignedTo: 'u',
      source: 'automation',
      automationJobId: 'JOB-9',
      TestCases: [{ TestCaseId: 'TC-1', TestStatus: 'Pass', automationJobId: 'JOB-9', automationSteps: [], finishedAt: '2030-01-01', runnerId: 'R', evidence: [] }]
    };
    expect(stripAutomationFields(body)).toEqual({ assignedTo: 'u', TestCases: [{ TestCaseId: 'TC-1', TestStatus: 'Pass' }] });
  });

  test('leaves ordinary bodies and non-list TestCases alone', () => {
    expect(stripAutomationFields({ assignedTo: 'u', source: 'ui' })).toEqual({ assignedTo: 'u', source: 'ui' });
    expect(stripAutomationFields({ TestCases: 'x' })).toEqual({ TestCases: 'x' });
    expect(stripAutomationFields(undefined)).toBeUndefined();
  });
});

describe('isPermanent: which failures go to the dead-letter stream', () => {
  test('a refused event or a missing run is permanent; anything else is retried', () => {
    expect(isPermanent(new PermanentResultError('Run gone'))).toBe(true);
    expect(isPermanent(Object.assign(new Error('connection reset'), { name: 'MongoNetworkError' }))).toBe(false);
  });
});

// PB-06: an iteration's result is its own row, labelled with its data values.
describe('iterations (PB-06)', () => {
  test('the row takes the iteration number and its values; dotted column names are left out', () => {
    const row = toAutomationRow(event({ batchId: 'BAT-3', iterationIndex: 2, iterationValues: [{ name: 'email', value: 'cy@example.com' }, { name: 'a.b', value: 'x' }] }));
    expect(row.iterationIndex).toBe(2);
    expect(row.iterationValues).toEqual({ email: 'cy@example.com' });
  });

  test('a single job is iteration 0 with no values, as before', () => {
    const row = toAutomationRow(event());
    expect(row.iterationIndex).toBe(0);
    expect(row.iterationValues).toBeUndefined();
  });

  test('a batch id must look like one', () => {
    expect(validateEvent(event({ batchId: 'BAT-3', iterationIndex: 1 }))).toBeNull();
    expect(validateEvent(event({ batchId: 'nope', iterationIndex: 1 }))).toMatch(/batchId/);
    expect(validateEvent(event({ batchId: 'BAT-3', iterationIndex: -1 }))).toMatch(/iterationIndex/);
  });
});

describe('rowUpdate and iteration values', () => {
  test("a single job filling a named row leaves that row's existing data values alone", () => {
    expect(Object.prototype.hasOwnProperty.call(rowUpdate(event()), 'iterationValues')).toBe(false);
  });
  test("an iteration's values are written", () => {
    expect(rowUpdate(event({ batchId: 'BAT-1', iterationIndex: 1, iterationValues: [{ name: 'email', value: 'b' }] })).iterationValues).toEqual({ email: 'b' });
  });
});
