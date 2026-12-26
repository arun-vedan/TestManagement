// The runs that hold a test case, newest first, for the Run panel's "Record
// results in" picker (PB-06 / RS-01 named runs). A route of its own because the
// list route cannot filter on TestCases.TestCaseId (the security stack deletes
// dotted query keys).

const TEST_CASE_ID_RE = /^TC-[0-9]+$/;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function parseQuery(query) {
  const { testCaseId, limit } = query || {};
  if (typeof testCaseId !== 'string' || !TEST_CASE_ID_RE.test(testCaseId)) return { error: 'testCaseId must be a test case id such as TC-12' };
  const n = typeof limit === 'string' && /^[0-9]+$/.test(limit) ? Number(limit) : NaN;
  return { testCaseId, limit: n >= 1 && n <= MAX_LIMIT ? n : DEFAULT_LIMIT };
}

function buildPipeline(projectId, testCaseId, limit) {
  return [
    // Runs a person made (or CI ingested); automation's own runs are not offered as targets.
    { $match: { projectId, 'TestCases.TestCaseId': testCaseId, source: { $ne: 'automation' } } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $limit: limit },
    {
      $project: {
        TestExecutionId: 1,
        source: 1,
        createdAt: 1,
        TestCases: { $filter: { input: '$TestCases', as: 'tc', cond: { $eq: ['$$tc.TestCaseId', testCaseId] } } }
      }
    }
  ];
}

function toRun(doc) {
  const iterations = [...new Set((doc.TestCases || []).map((tc) => (Number.isInteger(tc.iterationIndex) ? tc.iterationIndex : 0)))].sort((a, b) => a - b);
  return { runId: doc._id, runName: doc.TestExecutionId, source: doc.source, createdAt: doc.createdAt, iterations };
}

module.exports = { parseQuery, buildPipeline, toRun };
