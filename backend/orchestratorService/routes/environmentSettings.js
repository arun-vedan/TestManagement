const express = require('express');
const { ErrorResponse } = require('@srckube/service-core');
const { createEnvironmentSettingsControllers } = require('../controllers/environmentSettings');

// AM-16 / EX-03. Every route: keycloak.protect() → requireProjectScope() →
// authorize(action) (GV-04).
const RUN_ENVIRONMENTS_PATH = '/api/v1/run-environments';

// Exempt from xss-clean's "<" escaping (owner decision 2026-12-20, as for the
// automation tests and elements routes), so a secret or variable holding "<"
// is stored as typed. Safe because this router ends every unmatched request
// itself; mongo-sanitize still applies.
const XSS_EXEMPT_PATHS = [RUN_ENVIRONMENTS_PATH];

function createEnvironmentSettingsRouter({ protect, scope, authorizeFn, EnvironmentSettings, clients, auditFn, crypto }) {
  const c = createEnvironmentSettingsControllers({ EnvironmentSettings, clients, auditFn, crypto });
  const router = express.Router();

  router.route('/').get(protect(), scope(), authorizeFn('read'), c.list);
  router
    .route('/:environmentId')
    .get(protect(), scope(), authorizeFn('read'), c.validId, c.getOne)
    .put(protect(), scope(), authorizeFn('author_automation'), c.validId, c.update);
  router
    .route('/:environmentId/secrets/:name')
    .put(protect(), scope(), authorizeFn('manage_secrets'), c.validId, c.setSecret)
    .delete(protect(), scope(), authorizeFn('manage_secrets'), c.validId, c.deleteSecret);

  router.all('*', (req, res, next) => next(new ErrorResponse('Not found', 404)));
  return router;
}

module.exports = { createEnvironmentSettingsRouter, RUN_ENVIRONMENTS_PATH, XSS_EXEMPT_PATHS };
