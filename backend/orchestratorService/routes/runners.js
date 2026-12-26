const express = require('express');
const { createRunnerControllers } = require('../controllers/runners');

// Every route: keycloak.protect() → requireProjectScope() → authorize(action),
// in that order, like every other service since WP-117 (GV-04). The
// middleware arrive as arguments so the unit tests can check that order; the
// server passes the real ones.
//
// Registering and deleting need manage_runners (AM-06, GV-01): managers and
// admins. A runner attaches a machine to the project.
function createRunnersRouter({ protect, scope, authorizeFn, Runner, nextSequence, auditFn }) {
  const c = createRunnerControllers({ Runner, nextSequence, auditFn });
  const router = express.Router();

  router
    .route('/')
    .get(protect(), scope(), authorizeFn('read'), c.list)
    .post(protect(), scope(), authorizeFn('author_automation'), c.register);

  router
    .route('/:runnerId')
    .get(protect(), scope(), authorizeFn('read'), c.getOne)
    .delete(protect(), scope(), authorizeFn('author_automation'), c.remove);

  return router;
}

module.exports = { createRunnersRouter };
