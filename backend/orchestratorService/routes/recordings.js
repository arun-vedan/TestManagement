const express = require('express');
const { ErrorResponse } = require('@srckube/service-core');
const { createRecordingControllers } = require('../controllers/recordings');

// RC-01 / RC-05. Every route: keycloak.protect() → requireProjectScope() →
// authorize(action) (GV-04). Recording saves into a test, so starting and
// stopping need author_automation; reading needs read. Discarding a recording
// is the job cancel route (run_automation is held by every author).
const RECORDINGS_PATH = '/api/v1/recordings';

function createRecordingsRouter({ protect, scope, authorizeFn, Job, Runner, EnvironmentSettings, nextSequence, auditFn, clients, now }) {
  const c = createRecordingControllers({ Job, Runner, EnvironmentSettings, nextSequence, auditFn, clients, now });
  const router = express.Router();
  router.route('/').post(protect(), scope(), authorizeFn('author_automation'), c.create);
  router.route('/:jobId').get(protect(), scope(), authorizeFn('read'), c.getOne);
  router.route('/:jobId/stop').post(protect(), scope(), authorizeFn('author_automation'), c.stop);
  router.all('*', (req, res, next) => next(new ErrorResponse('Not found', 404)));
  return router;
}

module.exports = { createRecordingsRouter, RECORDINGS_PATH };
