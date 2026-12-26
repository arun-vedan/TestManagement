// Runner registration (AM-05). Every query is scoped to
// req.projectScope.projectId; create stamps it from the verified scope and
// takes only name, kind and capabilities from the body.

const crypto = require('crypto');
const { ErrorResponse, asyncHandler, roleCan } = require('@srckube/service-core');

const TOKEN_PREFIX = 'srk_rnr_';
const RUNNER_ID_RE = /^RNR-[0-9]+$/;

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function createRunnerControllers({ Runner, nextSequence, auditFn }) {
  const notFound = () => new ErrorResponse('Runner not found', 404);
  const actor = (req) => req.kauth.grant.access_token.content.sub;

  const register = asyncHandler(async (req, res, next) => {
    const { name, kind, capabilities } = req.body || {};
    if (capabilities !== undefined && !(Array.isArray(capabilities) && capabilities.every((c) => typeof c === 'string'))) {
      return next(new ErrorResponse('capabilities must be a list of strings', 400));
    }
    // AM-06: pool runners take anyone's jobs and their environment secrets, so
    // only manage_runners registers them. RC-01: an author may register their
    // own computer as a personal runner, which takes only its owner's record
    // jobs (controllers/agent.js), never a run job.
    const manager = roleCan(req.projectScope.role, 'manage_runners');
    if (!manager && kind !== 'local') return next(new ErrorResponse('Registering a pool runner needs manage_runners; you can register your own computer as a local runner', 403));
    // 32 random bytes; the caller sees it once, the database only its hash.
    const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    const id = await nextSequence();
    const sub = actor(req);
    const runner = await Runner.create({
      id,
      runnerId: `RNR-${id}`,
      projectId: req.projectScope.projectId,
      name,
      kind,
      capabilities: capabilities || [],
      personal: !manager,
      tokenHash: sha256(token),
      tokenPrefix: token.slice(0, 12),
      createdBy: sub,
      updatedBy: sub
    });
    const data = runner.toJSON();
    await auditFn(req, { entityType: 'runner', entityId: runner.runnerId, action: 'create', after: data });
    res.status(201).json({ success: true, data, registrationToken: token });
  });

  const list = asyncHandler(async (req, res) => {
    const runners = await Runner.find({ projectId: req.projectScope.projectId }).sort({ id: 1 });
    res.status(200).json({ success: true, count: runners.length, data: runners });
  });

  const getOne = asyncHandler(async (req, res, next) => {
    if (!RUNNER_ID_RE.test(req.params.runnerId)) return next(notFound());
    const runner = await Runner.findOne({ runnerId: req.params.runnerId, projectId: req.projectScope.projectId });
    if (!runner) return next(notFound());
    res.status(200).json({ success: true, data: runner });
  });

  // Deregistration revokes the token: a leaked token is useless once its runner is gone.
  const remove = asyncHandler(async (req, res, next) => {
    if (!RUNNER_ID_RE.test(req.params.runnerId)) return next(notFound());
    const filter = { runnerId: req.params.runnerId, projectId: req.projectScope.projectId };
    if (!roleCan(req.projectScope.role, 'manage_runners')) {
      // RC-01: without manage_runners, only your own personal runner.
      const found = await Runner.findOne(filter);
      if (!found) return next(notFound());
      if (!found.personal || found.createdBy !== actor(req)) return next(new ErrorResponse('Deleting this runner needs manage_runners', 403));
    }
    const runner = await Runner.findOneAndDelete(filter);
    if (!runner) return next(notFound());
    await auditFn(req, { entityType: 'runner', entityId: runner.runnerId, action: 'delete', before: runner.toJSON() });
    res.status(200).json({ success: true, data: {} });
  });

  return { register, list, getOne, remove };
}

module.exports = { createRunnerControllers, TOKEN_PREFIX };
