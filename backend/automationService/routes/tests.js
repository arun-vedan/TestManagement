const express = require('express');
const { createTestControllers } = require('../controllers/tests');

// Every route: keycloak.protect() → requireProjectScope() → authorize(action)
// (GV-04). The middleware arrive as arguments so the unit tests can check
// that order; the server passes the real ones.
function createTestsRouter({ protect, scope, authorizeFn, TestVersion, clients, auditFn }) {
  const c = createTestControllers({ TestVersion, clients, auditFn });
  const router = express.Router();

  router.route('/').get(protect(), scope(), authorizeFn('read'), c.list);
  // Before '/:testCaseId', which would otherwise take "usage" as an id.
  router.route('/usage').get(protect(), scope(), authorizeFn('read'), c.usage);
  router.route('/:testCaseId').get(protect(), scope(), authorizeFn('read'), c.getLatest);
  router
    .route('/:testCaseId/versions')
    .get(protect(), scope(), authorizeFn('read'), c.versions)
    .post(protect(), scope(), authorizeFn('write'), c.save);
  router.route('/:testCaseId/versions/:version').get(protect(), scope(), authorizeFn('read'), c.getVersion);

  return router;
}

module.exports = { createTestsRouter };
