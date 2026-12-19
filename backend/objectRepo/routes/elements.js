const express = require('express');
const { ErrorResponse } = require('@srckube/service-core');
const { createElementControllers } = require('../controllers/elements');

// Every route: keycloak.protect() → requireProjectScope() → authorize(action)
// (GV-04). The middleware arrive as arguments so the unit tests can check
// that order; the server passes the real ones.
function createElementsRouter({ protect, scope, authorizeFn, Element, nextSequence, auditFn }) {
  const c = createElementControllers({ Element, nextSequence, auditFn });
  const router = express.Router();

  router
    .route('/')
    .get(protect(), scope(), authorizeFn('read'), c.list)
    .post(protect(), scope(), authorizeFn('write'), c.create);

  router.route('/resolve').post(protect(), scope(), authorizeFn('read'), c.resolve);

  router
    .route('/:elementId')
    .get(protect(), scope(), authorizeFn('read'), c.getOne)
    .put(protect(), scope(), authorizeFn('write'), c.update)
    .delete(protect(), scope(), authorizeFn('delete'), c.remove);

  // Anything else ends here as 404, so it never falls through to the legacy
  // router's /:id routes mounted after this one.
  router.all('*', (req, res, next) => next(new ErrorResponse('Not found', 404)));

  return router;
}

module.exports = { createElementsRouter };
