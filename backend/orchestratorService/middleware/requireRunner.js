// Runner authentication for the agent routes (EX-05).
//
// Kong waves /api/v1/agent through with its jwt plugin's `anonymous`
// consumer (the WP-033 pattern), so this middleware is the only check. The
// runner sends the registration token in X-Runner-Token; it is hashed and
// looked up live on every request, with no cache, so deregistering a runner
// revokes its token on the very next request (WP-032's rule for machine
// credentials). Every failure gets the same 401, so a caller learns nothing
// about which part was wrong.

const crypto = require('crypto');
const { TOKEN_PREFIX } = require('../controllers/runners');

const HEADER = 'x-runner-token';
const REFUSED = { success: false, error: 'Runner token missing or invalid' };

function createRequireRunner({ Runner, now = () => new Date() }) {
  return async function requireRunner(req, res, next) {
    try {
      const token = req.headers[HEADER];
      if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX) || token.length > 200) return res.status(401).json(REFUSED);
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const runner = await Runner.findOne({ tokenHash }).select('+tokenHash');
      if (!runner) return res.status(401).json(REFUSED);
      await Runner.updateOne({ _id: runner._id }, { lastSeenAt: now(), status: 'online' });
      req.runner = runner;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { createRequireRunner, RUNNER_TOKEN_HEADER: HEADER };
