const express = require('express');
const { createJobControllers } = require('../controllers/jobs');

// Every route: keycloak.protect() → requireProjectScope() → authorize(action),
// as the runner routes (GV-04).
//
// TODO(AM-06): queueing and cancelling should require the "run automation"
// permission once AM-06 defines it; until then they use write.
function createJobsRouter({ protect, scope, authorizeFn, Job, nextSequence, auditFn, clients, now }) {
  const c = createJobControllers({ Job, nextSequence, auditFn, clients, now });
  const router = express.Router();

  router
    .route('/')
    .get(protect(), scope(), authorizeFn('read'), c.list)
    .post(protect(), scope(), authorizeFn('write'), c.create);

  router.route('/:jobId').get(protect(), scope(), authorizeFn('read'), c.getOne);
  router.route('/:jobId/cancel').post(protect(), scope(), authorizeFn('write'), c.cancel);

  return router;
}

module.exports = { createJobsRouter };
