// Calls from the orchestrator to automationService and objectRepo when a
// stored test is queued, and to releaseService for a run's environment.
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

    /** AM-16: { id, name, url } of a releaseService environment in the caller's project, or null. */
    async getEnvironment(req, environmentId) {
      const resp = await call(
        'releaseService',
        { method: 'get', path: `/api/v1/environments/${encodeURIComponent(environmentId)}`, headers: forwardHeaders(req) },
        { notFoundIsNull: true }
      );
      if (!resp) return null;
      const { _id, name, url } = resp.data.data;
      return { id: String(_id), name, url: url || '' };
    }
  };
}

module.exports = { createClients, DownstreamError, forwardHeaders };
