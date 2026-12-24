// RS-01 / RS-02: writes a finished automated job into a run. Subscribed in
// server.js to EVENT_STREAMS.AUTOMATION_RESULT (group testplanexecutionservice).
//
// Delivery is at least once: the orchestrator republishes until Redis accepts
// an event, so the same job can arrive more than once, and this handler must
// make that harmless:
//   - a named run (testExecutionId): the test case's iteration-0 row is filled
//     unless it already holds this job or a result that finished later;
//   - otherwise: one new run with source 'automation', keyed by the job (a
//     sparse unique index), so a second delivery finds it or loses the race.
// A malformed event, or a named run or row that has gone, throws: subscribe()
// moves it to the dead-letter stream, where it stays for an operator.

const { createLogger } = require('@srckube/service-core');
const { validateEvent, toAutomationRow, shouldApply } = require('../lib/automationResult');

const logger = createLogger('testPlanExecutionService:automationResult');
const SAVE_ATTEMPTS = 3;

function createAutomationResultHandler({ TestExecution }) {
  async function intoNamedRun(event) {
    for (let attempt = 1; ; attempt += 1) {
      const run = await TestExecution.findOne({ _id: event.testExecutionId, projectId: event.projectId });
      if (!run) throw new Error(`Run ${event.testExecutionId} not found in project ${event.projectId}`);
      const row = (run.TestCases || []).find((tc) => tc.TestCaseId === event.testCaseId && (tc.iterationIndex ?? 0) === 0);
      if (!row) throw new Error(`${run.TestExecutionId} has no row for ${event.testCaseId}`);
      if (!shouldApply(row, event)) return 'skipped';
      row.set(toAutomationRow(event));
      try {
        await run.save();
        return 'updated';
      } catch (err) {
        // Someone changed the run between read and save (Mongoose versioning
        // on the TestCases array): read it again.
        if (err.name !== 'VersionError' || attempt >= SAVE_ATTEMPTS) throw err;
      }
    }
  }

  async function intoOwnRun(event) {
    if (await TestExecution.findOne({ projectId: event.projectId, automationJobId: event.jobId })) return 'skipped';
    try {
      await TestExecution.create({
        projectId: event.projectId,
        source: 'automation',
        automationJobId: event.jobId,
        ...(Number.isInteger(event.environmentNumericId) ? { environmentId: event.environmentNumericId } : {}),
        TestCases: [toAutomationRow(event, { ownRun: true })]
      });
      return 'created';
    } catch (err) {
      if (err.code === 11000) return 'skipped';
      throw err;
    }
  }

  return async function handleAutomationResult(event, meta = {}) {
    const problem = validateEvent(event);
    if (problem) throw new Error(`automation-result event refused: ${problem}`);
    const outcome = event.testExecutionId ? await intoNamedRun(event) : await intoOwnRun(event);
    logger.info('automation result recorded', { jobId: event.jobId, projectId: event.projectId, outcome, eventId: meta.id });
    return outcome;
  };
}

module.exports = { createAutomationResultHandler };
