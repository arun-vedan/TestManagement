const express = require('express');
const { createJobControllers } = require('../controllers/jobs');

// Every route: keycloak.protect() → requireProjectScope() → authorize(action),
// as the runner routes (GV-04). Queueing and cancelling need run_automation
// (AM-06): contributors and up.
function createJobsRouter({ protect, scope, authorizeFn, Job, EnvironmentSettings, nextSequence, auditFn, clients, now }) {
  const c = createJobControllers({ Job, EnvironmentSettings, nextSequence, auditFn, clients, now });
  const router = express.Router();

  router
    .route('/')
    .get(protect(), scope(), authorizeFn('read'), c.list)
    .post(protect(), scope(), authorizeFn('run_automation'), c.create);

  router.route('/:jobId').get(protect(), scope(), authorizeFn('read'), c.getOne);
  router.route('/:jobId/cancel').post(protect(), scope(), authorizeFn('run_automation'), c.cancel);

  return router;
}

module.exports = { createJobsRouter };
