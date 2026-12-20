// Stand-ins for keycloak.protect(), requireProjectScope() and authorize(),
// for router unit tests. They record the order they ran in, so a test can
// prove every route runs protect → scope → authorize(action). authorize
// decides with the real shared role table, so a route asking for the wrong
// action is refused or allowed exactly as it would be in the service.

const { roleCan } = require('../service-core/permissions');

function stubAuth({ projectId = 7, role = 'admin', sub = 'user-sub' } = {}) {
  const order = [];
  return {
    order,
    protect: () => (req, res, next) => {
      order.push('protect');
      req.kauth = { grant: { access_token: { content: { sub } } } };
      next();
    },
    scope: () => (req, res, next) => {
      order.push('scope');
      req.projectScope = { projectId, role, status: 'active', project: { id: projectId } };
      next();
    },
    authorizeFn: (action) => (req, res, next) => {
      order.push(`authorize:${action}`);
      if (!roleCan(role, action)) return res.status(403).json({ success: false, error: 'forbidden' });
      next();
    }
  };
}

module.exports = { stubAuth };
