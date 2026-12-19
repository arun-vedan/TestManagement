// Stand-ins for keycloak.protect(), requireProjectScope() and authorize(),
// for router unit tests. They record the order they ran in, so a test can
// prove every route runs protect → scope → authorize(action).

const ALLOWED = { admin: ['read', 'write', 'delete'], viewer: ['read'] };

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
      if (!ALLOWED[role].includes(action)) return res.status(403).json({ success: false, error: 'forbidden' });
      next();
    }
  };
}

module.exports = { stubAuth };
