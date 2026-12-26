// RS-02: a test case's automated results across runs, newest first, for the
// Automation tab. A route of its own because the list route cannot filter on
// TestCases.TestCaseId: the security stack deletes dotted query keys, so the
// filter would vanish and every run would come back.
//
// Only projectId is indexed on testexecutions; the first $match narrows by it
// and then scans that project's runs for the case. Fine at today's volume; a
// { projectId: 1, 'TestCases.TestCaseId': 1 } index is the step up (GR-7: additive).

const TEST_CASE_ID_RE = /^TC-[0-9]+$/;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function parseQuery(query) {
  const { testCaseId, limit } = query || {};
  if (typeof testCaseId !== 'string' || !TEST_CASE_ID_RE.test(testCaseId)) {
    return { error: 'testCaseId must be a test case id such as TC-12' };
  }
  const n = typeof limit === 'string' && /^[0-9]+$/.test(limit) ? Number(limit) : NaN;
  return { testCaseId, limit: n >= 1 && n <= MAX_LIMIT ? n : DEFAULT_LIMIT };
}

function buildPipeline(projectId, testCaseId, limit) {
  return [
    { $match: { projectId, 'TestCases.TestCaseId': testCaseId } },
    { $unwind: '$TestCases' },
    { $match: { 'TestCases.TestCaseId': testCaseId, 'TestCases.automationJobId': { $exists: true } } },
    { $sort: { 'TestCases.finishedAt': -1, 'TestCases.startedAt': -1, _id: -1 } },
    { $limit: limit }
  ];
}

function toResult(doc) {
  const row = doc.TestCases || {};
  return {
    runId: doc._id,
    runName: doc.TestExecutionId,
    source: doc.source,
    testCaseId: row.TestCaseId,
    status: row.TestStatus,
    automationJobId: row.automationJobId,
    automationVersion: row.automationVersion,
    environmentName: row.environmentName,
    runnerId: row.runnerId,
    browser: row.browser,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    durationMs: row.durationMs,
    errorMessage: row.errorMessage,
    automationSteps: Array.isArray(row.automationSteps) ? row.automationSteps : [],
    // PB-06: which dataset row this result ran with.
    iterationIndex: Number.isInteger(row.iterationIndex) ? row.iterationIndex : 0,
    ...(row.iterationValues && Object.keys(row.iterationValues).length > 0 ? { iterationValues: row.iterationValues } : {})
  };
}

module.exports = { parseQuery, buildPipeline, toResult };
