// Run `middleware` (one function, or an array such as keycloak.middleware()
// returns) for every request except those under `prefix`.

function unlessPath(prefix, middleware) {
  const chain = Array.isArray(middleware) ? middleware : [middleware];
  const under = (path) => path === prefix || path.startsWith(prefix + '/');
  return function unlessPathMiddleware(req, res, next) {
    if (under(req.path)) return next();
    let i = 0;
    const step = (err) => {
      if (err || i >= chain.length) return next(err);
      const mw = chain[i++];
      try {
        return mw(req, res, step);
      } catch (e) {
        return next(e);
      }
    };
    return step();
  };
}

module.exports = { unlessPath };
