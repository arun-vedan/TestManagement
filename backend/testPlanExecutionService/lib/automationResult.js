// RS-01 / RS-02: how a finished automated job (an `automation-result` event
// from orchestratorService) becomes a row in a run. Pure functions; the
// consumer in ../consumers/automationResult.js loads and saves.
//
// The event carries step summaries the agent already masked, and never env or
// data values, so nothing here can carry a secret.

// error: the test could not reach a verdict (runner lost, browser failed), so
// the case is Blocked rather than failed. cancelled keeps the steps that ran
// (EX-06) under No Run.
const STATUS_MAP = { passed: 'Pass', failed: 'Fail', error: 'Blocked', cancelled: 'No Run' };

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
  return null;
}

/** The row fields for this result. ownRun adds what a new automation run's only row needs. */
function toAutomationRow(event, { ownRun = false } = {}) {
  const row = {
    TestCaseId: event.testCaseId,
    TestStatus: STATUS_MAP[event.status],
    iterationIndex: 0,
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

/** Whether the event should be written over this row: never twice for one job, never older over newer. */
function shouldApply(row, event) {
  if (row.automationJobId === event.jobId) return false;
  if (row.finishedAt && new Date(row.finishedAt).getTime() > new Date(event.finishedAt).getTime()) return false;
  return true;
}

module.exports = { STATUS_MAP, validateEvent, toAutomationRow, shouldApply };
