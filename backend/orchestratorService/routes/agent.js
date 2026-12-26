const express = require('express');
const { createAgentControllers } = require('../controllers/agent');

// The agent's routes (EX-05). Authenticated by the runner token only
// (requireRunner), not Keycloak: Kong passes this path through to the
// service with its `anonymous` consumer. Nothing here reads X-Project-Id; the
// project is the runner's own.
function createAgentRouter({ requireRunner, Job, EnvironmentSettings, crypto, pollMs, maxWaitMs, now, onFinished }) {
  const c = createAgentControllers({ Job, EnvironmentSettings, crypto, pollMs, maxWaitMs, now, onFinished });
  const router = express.Router();
  router.use(requireRunner);
  router.post('/heartbeat', c.heartbeat);
  router.post('/jobs/claim', c.claim);
  router.post('/jobs/:jobId/steps', c.reportStep);
  router.post('/jobs/:jobId/complete', c.complete);
  router.post('/jobs/:jobId/secrets', c.secrets);
  router.post('/jobs/:jobId/recording', c.recordProgress);
  return router;
}

module.exports = { createAgentRouter };
