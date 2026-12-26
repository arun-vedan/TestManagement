// Calls from the orchestrator to automationService and objectRepo when a
// stored test is queued, to releaseService for a run's environment, and to
// testPlanExecutionService and testRepoService for where its result goes (RS-01).
// Each forwards the caller's own Authorization and project, so scope and permissions apply in the called service exactly as
// they would to the caller. (automationService/lib/clients.js has the same
// shape for its own calls.)

const { requestWithRetry, PROJECT_ID_HEADER, CORRELATION_HEADER } = require('@srckube/service-core');

class DownstreamError extends Error {
  /** status: 502 for a failure to reach the service; 401/403 passed on as-is. */
  constructor(service, status, message) {
    super(message || `Could not reach ${service}`);
    this.name = 'DownstreamError';
    this.service = service;
    this.status = status;
  }
}

function forwardHeaders(req) {
  return {
    Authorization: req.headers.authorization,
    [PROJECT_ID_HEADER]: String(req.projectScope.projectId),
    [CORRELATION_HEADER]: req.correlationId
  };
}

function createClients({ request = requestWithRetry, env = process.env } = {}) {
  /** Returns the response, null on a 404 when notFoundIsNull, or throws DownstreamError. */
  async function call(service, config, { notFoundIsNull = false } = {}) {
    const host = env[service];
    if (!host) throw new DownstreamError(service, 502);
    try {
      return await request({ ...config, url: `http://${host}${config.path}` });
    } catch (err) {
      const status = err.response && err.response.status;
      if (status === 404 && notFoundIsNull) return null;
      if (status === 401 || status === 403) {
        const body = err.response.data || {};
        throw new DownstreamError(service, status, typeof body.error === 'string' ? body.error : `${service} refused the request`);
      }
      throw new DownstreamError(service, 502);
    }
  }

  return {
    /** { version, spec } of the latest (or the given) version, or null. */
    async getTestVersion(req, testCaseId, version) {
      const path = `/api/v1/automation/tests/${encodeURIComponent(testCaseId)}${version === undefined ? '' : `/versions/${version}`}`;
      const resp = await call('automationService', { method: 'get', path, headers: forwardHeaders(req) }, { notFoundIsNull: true });
      if (!resp) return null;
      const { version: n, spec } = resp.data.data;
      return { version: n, spec };
    },

    /** AD-05: { version, group } of shared step SS-n's latest automated steps, or null. */
    async getGroupVersion(req, sharedStepId) {
      const path = `/api/v1/automation/tests/groups/${encodeURIComponent(sharedStepId)}`;
      const resp = await call('automationService', { method: 'get', path, headers: forwardHeaders(req) }, { notFoundIsNull: true });
      if (!resp) return null;
      const { version, group } = resp.data.data;
      return { version, group };
    },

    /** { elements: [{ name, locators }], missing: [name] } in the caller's project. */
    async resolveElements(req, application, names) {
      const resp = await call('objectRepoService', {
        method: 'post',
        path: '/api/v1/objectrepo/elements/resolve',
        data: { application, names },
        headers: forwardHeaders(req)
      });
      return resp.data.data;
    },

    /** RC-01: every element of the application in the caller's project, as { name: "Page.Name", locators }. */
    async listElements(req, application) {
      const resp = await call('objectRepoService', {
        method: 'get',
        path: `/api/v1/objectrepo/elements?application=${encodeURIComponent(application)}`,
        headers: forwardHeaders(req)
      });
      return resp.data.data.map((e) => ({ name: `${e.page}.${e.name}`, locators: e.locators }));
    },

    /** AM-16: { id, name, url } of a releaseService environment in the caller's project, or null. */
    async getEnvironment(req, environmentId) {
      const resp = await call(
        'releaseService',
        { method: 'get', path: `/api/v1/environments/${encodeURIComponent(environmentId)}`, headers: forwardHeaders(req) },
        { notFoundIsNull: true }
      );
      if (!resp) return null;
      const { _id, id: numericId, name, url } = resp.data.data;
      return { id: String(_id), ...(Number.isInteger(numericId) ? { numericId } : {}), name, url: url || '' };
    },

    /** RS-01: { id, name, rows: [{ testCaseId, iterationIndex }] } of a run in the caller's project, or null. */
    async getRun(req, runId) {
      const resp = await call(
        'testPlanExecutionService',
        { method: 'get', path: `/api/v1/testexecution/${encodeURIComponent(runId)}`, headers: forwardHeaders(req) },
        { notFoundIsNull: true }
      );
      if (!resp) return null;
      const run = resp.data.data;
      return {
        id: String(run._id),
        name: run.TestExecutionId,
        rows: (run.TestCases || []).map((tc) => ({ testCaseId: tc.TestCaseId, iterationIndex: tc.iterationIndex ?? 0 }))
      };
    },

    /** PB-06: { columns, rows } of the test case's bound dataset, or null when it has none. */
    async getTestCaseDataset(req, testCaseId) {
      const tc = await call('testRepoService', { method: 'get', path: `/api/v1/testrepo?TestCaseId=${encodeURIComponent(testCaseId)}`, headers: forwardHeaders(req) });
      const found = ((tc.data && tc.data.data) || []).find((t) => t.TestCaseId === testCaseId);
      if (!found || !found.datasetId) return null;
      const ds = await call('testRepoService', { method: 'get', path: `/api/v1/dataset/${encodeURIComponent(String(found.datasetId))}`, headers: forwardHeaders(req) }, { notFoundIsNull: true });
      if (!ds) return null;
      const { columns, rows } = ds.data.data;
      return { columns: columns || [], rows: rows || [] };
    },

    /** RS-01: the test case's summary, for the run row, or null. */
    async getTestCaseSummary(req, testCaseId) {
      const resp = await call('testRepoService', {
        method: 'get',
        path: '/api/v1/testrepo',
        params: { TestCaseId: testCaseId, select: 'TestCaseId,TestCaseSummary' },
        headers: forwardHeaders(req)
      });
      const match = (resp.data.data || []).find((tc) => tc.TestCaseId === testCaseId);
      return match && typeof match.TestCaseSummary === 'string' ? match.TestCaseSummary : null;
    }
  };
}

module.exports = { createClients, DownstreamError, forwardHeaders };
