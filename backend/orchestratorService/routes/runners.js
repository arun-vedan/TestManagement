const express = require('express');
const { createRunnerControllers } = require('../controllers/runners');

// Every route: keycloak.protect() → requireProjectScope() → authorize(action),
// in that order, like every other service since WP-117 (GV-04). The
// middleware arrive as arguments so the unit tests can check that order; the
// server passes the real ones.
//
// TODO(AM-06): registering and deleting runners should require the new
// "manage runners" permission (GV-01). Until AM-06 defines it, they use the
// existing write and delete actions, so viewers are refused.
function createRunnersRouter({ protect, scope, authorizeFn, Runner, nextSequence, auditFn }) {
  const c = createRunnerControllers({ Runner, nextSequence, auditFn });
  const router = express.Router();

  router
    .route('/')
    .get(protect(), scope(), authorizeFn('read'), c.list)
    .post(protect(), scope(), authorizeFn('write'), c.register);

  router
    .route('/:runnerId')
    .get(protect(), scope(), authorizeFn('read'), c.getOne)
    .delete(protect(), scope(), authorizeFn('delete'), c.remove);

  return router;
}

module.exports = { createRunnersRouter };
