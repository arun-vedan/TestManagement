const express = require('express');
const { ErrorResponse } = require('@srckube/service-core');
const { createTestControllers } = require('../controllers/tests');
const { createGroupControllers } = require('../controllers/groups');

// Every route: keycloak.protect() → requireProjectScope() → authorize(action)
// (GV-04). The middleware arrive as arguments so the unit tests can check
// that order; the server passes the real ones.
const TESTS_PATH = '/api/v1/automation/tests';
// The only route of this service that skips xss-clean (2026-12-19 owner
// decision), so "<" in a step arrives as typed. Safe because the router ends
// every unmatched request itself; the legacy router keeps the escaping.
const XSS_EXEMPT_PATHS = [TESTS_PATH];

function createTestsRouter({ protect, scope, authorizeFn, TestVersion, GroupVersion, clients, auditFn }) {
  const c = createTestControllers({ TestVersion, GroupVersion, clients, auditFn });
  const router = express.Router();

  router.route('/').get(protect(), scope(), authorizeFn('read'), c.list);
  // Before '/:testCaseId', which would otherwise take "usage" as an id.
  // AD-05: step groups, before '/:testCaseId' like usage. They live under this
  // router so they keep its "<" exemption and its catch-all 404.
  if (GroupVersion) {
    const g = createGroupControllers({ GroupVersion, clients, auditFn });
    router.route('/groups').get(protect(), scope(), authorizeFn('read'), g.list);
    router.route('/groups/:sharedStepId').get(protect(), scope(), authorizeFn('read'), g.getLatest);
    router
      .route('/groups/:sharedStepId/versions')
      .get(protect(), scope(), authorizeFn('read'), g.versions)
      .post(protect(), scope(), authorizeFn('author_automation'), g.save);
    router.route('/groups/:sharedStepId/versions/:version').get(protect(), scope(), authorizeFn('read'), g.getVersion);
  }
  router.route('/usage').get(protect(), scope(), authorizeFn('read'), c.usage);
  router.route('/usage/counts').get(protect(), scope(), authorizeFn('read'), c.usageCounts);
  router.route('/:testCaseId').get(protect(), scope(), authorizeFn('read'), c.getLatest);
  router
    .route('/:testCaseId/versions')
    .get(protect(), scope(), authorizeFn('read'), c.versions)
    .post(protect(), scope(), authorizeFn('author_automation'), c.save);
  router.route('/:testCaseId/versions/:version').get(protect(), scope(), authorizeFn('read'), c.getVersion);

  // Anything else ends here as 404, so it never falls through to the legacy
  // router's /:id routes mounted after this one.
  router.all('*', (req, res, next) => next(new ErrorResponse('Not found', 404)));

  return router;
}

module.exports = { createTestsRouter, TESTS_PATH, XSS_EXEMPT_PATHS };
