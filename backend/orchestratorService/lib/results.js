// RS-01 / RS-02: the outbox for finished stored-test jobs.
//
// A stored-test job is marked resultState 'pending' when it finishes (agent
// completion or stale expiry). A cancelled job records nothing. This
// publishes each pending job's result on the automation-result stream, where
// testPlanExecutionService writes it into a run, and marks the job
// 'published' once Redis has accepted it (XADD returned an id).
//
// publishEvent() is fail-open: it resolves null when Redis is down rather than
// throwing. So a refused publish leaves the job pending, counts the attempt,
// and ends the pass; the sweeper (server.js) tries again. Two passes may
// publish the same job; the consumer is idempotent by jobId.
//
// The event is built from the job, and never carries env or data values: step
// summaries are the ones the agent already masked.

const { EVENT_STREAMS } = require('@srckube/service-core');

const BATCH = 50;
const iso = (d) => (d ? new Date(d).toISOString() : undefined);

function resultEvent(job) {
  const j = job.toJSON ? job.toJSON() : job;
  const event = {
    jobId: j.jobId,
    projectId: j.projectId,
    testCaseId: j.testCaseId,
    testCaseSummary: j.testCaseSummary,
    automationVersion: j.automationVersion,
    testExecutionId: j.testExecutionId,
    status: j.status,
    startedAt: iso(j.startedAt),
    finishedAt: iso(j.finishedAt),
    durationMs: j.startedAt && j.finishedAt ? new Date(j.finishedAt) - new Date(j.startedAt) : undefined,
    error: j.error ? { kind: j.error.kind, message: j.error.message } : undefined,
    steps: (j.steps || []).map(({ index, keyword, summary, status, durationMs, error }) => ({
      index,
      keyword,
      summary,
      status,
      durationMs,
      ...(error ? { error: { kind: error.kind, message: error.message } } : {})
    })),
    evidence: (j.evidence || []).map(({ kind, name }) => ({ kind, name })),
    runnerId: j.runnerId || undefined,
    browser: j.browser,
    environmentId: j.environmentId,
    environmentNumericId: j.environmentNumericId,
    environmentName: j.environmentName,
    createdBy: j.createdBy,
    // PB-06: which iteration of which batch, and its row (dataset content, never env or secrets).
    batchId: j.batchId,
    iterationIndex: j.batchId ? j.iterationIndex : undefined,
    iterationValues: j.batchId && j.iterationValues ? j.iterationValues.map(({ name, value }) => ({ name, value })) : undefined
  };
  for (const k of Object.keys(event)) if (event[k] === undefined) delete event[k];
  return event;
}

function createResultPublisher({ Job, publish, now = () => new Date(), logger = console }) {
  async function publishPending(limit = BATCH) {
    const pending = await Job.find({ resultState: 'pending' }).sort({ finishedAt: 1 }).limit(limit);
    let published = 0;
    for (const job of pending) {
      let id = null;
      try {
        id = await publish(EVENT_STREAMS.AUTOMATION_RESULT, resultEvent(job));
      } catch (err) {
        id = null;
      }
      const filter = { projectId: job.projectId, jobId: job.jobId, resultState: 'pending' };
      if (!id) {
        await Job.updateOne(filter, { resultAttempts: (job.resultAttempts || 0) + 1 });
        return { published, failed: true };
      }
      await Job.updateOne(filter, { resultState: 'published', resultPublishedAt: now() });
      published += 1;
    }
    return { published, failed: false };
  }

  /** A pass that never rejects, for after a completion and for the sweeper. */
  async function nudge() {
    try {
      await publishPending();
    } catch (err) {
      logger.error(`Publishing automation results failed: ${err.message}`);
    }
  }

  return { publishPending, nudge };
}

module.exports = { resultEvent, createResultPublisher, BATCH };
