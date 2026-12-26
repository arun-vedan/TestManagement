// RS-01 / RS-02: how a finished automated job (an `automation-result` event
// from orchestratorService) becomes a row in a run. Pure functions; the
// consumer in ../consumers/automationResult.js loads and saves.
//
// The event carries step summaries the agent already masked, and never env or
// data values, so nothing here can carry a secret.

// error: the test could not reach a verdict (runner lost, browser failed), so
// the case is Blocked rather than failed. A cancelled job records nothing: the
// person stopped it, and a No Run would replace the case's last real verdict
// in coverage. Its partial steps stay on the job (EX-06).
const STATUS_MAP = { passed: 'Pass', failed: 'Fail', error: 'Blocked' };

// Every row field a result owns. Filling a named row again sets all of them,
// clearing those the new result lacks, so no field of an older result lingers.
const AUTOMATION_ROW_FIELDS = [
  'TestStatus',
  'automationJobId',
  'automationVersion',
  'runnerId',
  'browser',
  'environmentName',
  'startedAt',
  'finishedAt',
  'durationMs',
  'errorMessage',
  'automationSteps',
  'evidence',
  'updatedBy'
];
// What a client body may never set: only the automation stream writes these.
const RUN_LEVEL_FIELDS = ['source', 'automationJobId'];
const CLIENT_FORBIDDEN_ROW_FIELDS = ['automationJobId', 'automationVersion', 'runnerId', 'browser', 'environmentName', 'finishedAt', 'automationSteps', 'evidence'];

/** A failure that retrying cannot fix: the event goes to the dead-letter stream. */
class PermanentResultError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PermanentResultError';
  }
}
const isPermanent = (err) => err instanceof PermanentResultError;

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

const errorText = (error) => (error && typeof error.message === 'string' ? error.message : undefined);
const asDate = (v) => (v ? new Date(v) : undefined);

/** A message naming what is wrong with the event, or null. */
function validateEvent(event) {
  if (!event || typeof event !== 'object') return 'the event must be an object';
  if (!Number.isInteger(event.projectId)) return 'projectId must be a whole number';
  if (typeof event.jobId !== 'string' || !event.jobId) return 'jobId is required';
  if (typeof event.testCaseId !== 'string' || !event.testCaseId) return 'testCaseId is required';
  if (!Object.prototype.hasOwnProperty.call(STATUS_MAP, event.status)) return `status must be one of ${Object.keys(STATUS_MAP).join(', ')}`;
  if (!event.finishedAt || Number.isNaN(new Date(event.finishedAt).getTime())) return 'finishedAt is required';
  if (event.testExecutionId !== undefined && !(typeof event.testExecutionId === 'string' && OBJECT_ID_RE.test(event.testExecutionId))) {
    return 'testExecutionId must be a run id';
  }
  // PB-06: an iteration of a batch.
  if (event.batchId !== undefined && !(typeof event.batchId === 'string' && /^BAT-[0-9]+$/.test(event.batchId))) return 'batchId must look like BAT-12';
  if (event.iterationIndex !== undefined && !(Number.isInteger(event.iterationIndex) && event.iterationIndex >= 0)) return 'iterationIndex must be a whole number from 0';
  return null;
}

/** The row fields for this result. ownRun adds what a new automation run's only row needs. */
function toAutomationRow(event, { ownRun = false } = {}) {
  const row = {
    TestCaseId: event.testCaseId,
    TestStatus: STATUS_MAP[event.status],
    iterationIndex: Number.isInteger(event.iterationIndex) ? event.iterationIndex : 0,
    // PB-06: the row's data values, as manual iterations show them. A column
    // name with a dot cannot be a Map key in Mongo, so it is left out.
    iterationValues: Array.isArray(event.iterationValues)
      ? Object.fromEntries(event.iterationValues.filter((v) => v && typeof v.name === 'string' && v.name && !v.name.includes('.') && !v.name.startsWith('$')).map((v) => [v.name, String(v.value ?? '')]))
      : undefined,
    automationJobId: event.jobId,
    automationVersion: event.automationVersion,
    runnerId: event.runnerId,
    browser: event.browser,
    environmentName: event.environmentName,
    startedAt: asDate(event.startedAt),
    finishedAt: asDate(event.finishedAt),
    durationMs: event.durationMs,
    errorMessage: errorText(event.error),
    automationSteps: (event.steps || []).map((s) => ({
      index: s.index,
      keyword: s.keyword,
      summary: s.summary,
      status: s.status,
      durationMs: s.durationMs,
      ...(errorText(s.error) !== undefined ? { errorMessage: errorText(s.error) } : {})
    })),
    evidence: (event.evidence || []).map(({ kind, name }) => ({ kind, name })),
    updatedBy: event.createdBy
  };
  if (event.testCaseSummary) row.TestCaseSummary = event.testCaseSummary;
  // As CI ingest does: an empty manual step list stops first-open enrichment
  // from pushing manual steps or dataset iteration rows into an automated run.
  if (ownRun) {
    row.TestSteps = [];
    row.createdBy = event.createdBy;
  }
  for (const k of Object.keys(row)) if (row[k] === undefined) delete row[k];
  return row;
}

/** The full set of automation fields for an existing (named) row: absent ones become undefined, which unsets them. */
function rowUpdate(event) {
  const row = toAutomationRow(event);
  const update = Object.fromEntries(AUTOMATION_ROW_FIELDS.map((f) => [f, row[f]]));
  // PB-06: an iteration writes its data values; a single job leaves a row's
  // existing values (a manual iteration's) as they are.
  if (row.iterationValues !== undefined) update.iterationValues = row.iterationValues;
  return update;
}

/** A client's run body without the fields only the automation stream may write. */
function stripAutomationFields(body) {
  if (!body || typeof body !== 'object') return body;
  const out = { ...body };
  if (out.source !== 'ui') delete out.source;
  for (const f of RUN_LEVEL_FIELDS.filter((x) => x !== 'source')) delete out[f];
  if (Array.isArray(out.TestCases)) {
    out.TestCases = out.TestCases.map((tc) => {
      if (!tc || typeof tc !== 'object') return tc;
      const copy = { ...tc };
      for (const f of CLIENT_FORBIDDEN_ROW_FIELDS) delete copy[f];
      return copy;
    });
  }
  return out;
}

/** Whether the event should be written over this row: never twice for one job, never older over newer. */
function shouldApply(row, event) {
  if (row.automationJobId === event.jobId) return false;
  if (row.finishedAt && new Date(row.finishedAt).getTime() > new Date(event.finishedAt).getTime()) return false;
  return true;
}

module.exports = {
  STATUS_MAP,
  AUTOMATION_ROW_FIELDS,
  PermanentResultError,
  isPermanent,
  validateEvent,
  toAutomationRow,
  rowUpdate,
  shouldApply,
  stripAutomationFields
};
