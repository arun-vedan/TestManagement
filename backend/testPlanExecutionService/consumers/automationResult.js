// RS-01 / RS-02: writes a finished automated job into a run. Subscribed in
// server.js to EVENT_STREAMS.AUTOMATION_RESULT (group testplanexecutionservice).
//
// Delivery is at least once: the orchestrator republishes until Redis accepts
// an event, so the same job can arrive more than once, and this handler must
// make that harmless:
//   - a named run (testExecutionId): the test case's iteration-0 row is filled
//     unless it already holds this job or a result that finished later;
//   - otherwise: one new run with source 'automation', keyed by the job (unique per
//     project), so a second delivery finds it or loses the race.
// A malformed event, or a named run or row that has gone, is a
// PermanentResultError: subscribe() moves it to the dead-letter stream, where
// it stays for an operator. Any other failure (a Mongo blip) is retried: the
// message stays pending and is reclaimed (server.js passes `retryable`).

const { createLogger } = require('@srckube/service-core');
const { validateEvent, toAutomationRow, rowUpdate, shouldApply, PermanentResultError } = require('../lib/automationResult');

const logger = createLogger('testPlanExecutionService:automationResult');
const SAVE_ATTEMPTS = 3;

function createAutomationResultHandler({ TestExecution }) {
  async function intoNamedRun(event) {
    for (let attempt = 1; ; attempt += 1) {
      const run = await TestExecution.findOne({ _id: event.testExecutionId, projectId: event.projectId });
      if (!run) throw new PermanentResultError(`Run ${event.testExecutionId} not found in project ${event.projectId}`);
      const row = (run.TestCases || []).find((tc) => tc.TestCaseId === event.testCaseId && (tc.iterationIndex ?? 0) === 0);
      if (!row) throw new PermanentResultError(`${run.TestExecutionId} has no row for ${event.testCaseId}`);
      if (!shouldApply(row, event)) return 'skipped';
      // Every automation field, so nothing of an earlier result lingers.
      row.set(rowUpdate(event));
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
      // Another delivery of this job won the race -- but only if its run is
      // really there, in this project; anything else must not pass silently.
      if (err.code === 11000) {
        if (await TestExecution.findOne({ projectId: event.projectId, automationJobId: event.jobId })) return 'skipped';
        throw new PermanentResultError(`A run for ${event.jobId} collided but none exists in project ${event.projectId}`);
      }
      throw err;
    }
  }

  return async function handleAutomationResult(event, meta = {}) {
    const problem = validateEvent(event);
    if (problem) throw new PermanentResultError(`automation-result event refused: ${problem}`);
    const outcome = event.testExecutionId ? await intoNamedRun(event) : await intoOwnRun(event);
    logger.info('automation result recorded', { jobId: event.jobId, projectId: event.projectId, outcome, eventId: meta.id });
    return outcome;
  };
}

module.exports = { createAutomationResultHandler };
