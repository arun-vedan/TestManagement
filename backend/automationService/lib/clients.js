// Calls from automationService to testRepoService and objectRepo. Each one
// forwards the caller's own Authorization and project, as testPlanExecution
// and reporting already do, so project scope and permissions apply in the
// called service exactly as they would to the caller.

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
  async function call(service, config) {
    const host = env[service];
    if (!host) throw new DownstreamError(service, 502);
    try {
      return await request({ ...config, url: `http://${host}${config.path}` });
    } catch (err) {
      const status = err.response && err.response.status;
      if (status === 401 || status === 403) {
        const body = err.response.data || {};
        throw new DownstreamError(service, status, typeof body.error === 'string' ? body.error : `${service} refused the request`);
      }
      throw new DownstreamError(service, 502);
    }
  }

  return {
    /** { version } of the test case in the caller's project, or null. */
    async getTestCase(req, testCaseId) {
      const resp = await call('testRepoService', {
        method: 'get',
        path: `/api/v1/testrepo?TestCaseId=${encodeURIComponent(testCaseId)}`,
        headers: forwardHeaders(req)
      });
      const found = ((resp.data && resp.data.data) || []).find((tc) => tc.TestCaseId === testCaseId);
      if (!found) return null;
      return { version: typeof found.version === 'number' ? found.version : 1 };
    },

    /** AD-05: { title } of shared step SS-n in the caller's project, or null. */
    async getSharedStep(req, sharedStepId) {
      const resp = await call('testRepoService', {
        method: 'get',
        path: `/api/v1/sharedstep?SharedStepId=${encodeURIComponent(sharedStepId)}`,
        headers: forwardHeaders(req)
      });
      const found = ((resp.data && resp.data.data) || []).find((s) => s.SharedStepId === sharedStepId);
      return found ? { title: found.title } : null;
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
    }
  };
}

module.exports = { createClients, DownstreamError, forwardHeaders };
