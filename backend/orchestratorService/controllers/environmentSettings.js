// AM-16 / EX-03: an environment's run settings: variables, whether it is
// protected, and its sealed secrets. Every query is scoped to
// req.projectScope.projectId. Secret values are sealed on the way in and never
// leave in a response, an audit event or an error message (GV-02).
//
// Extra checks beyond the route's own action, from the shared role table:
// - changing `protected` needs manage_secrets (only those it restrains could
//   want to lift it, so it sits with the people who own the secrets);
// - changing a protected environment's variables, or confirming its URL,
//   needs run_protected_environments (they decide where its secrets go).
//
// Protecting an environment pins the URL releaseService has for it then.
// releaseService lets any writer change that URL, so a protected environment
// runs only while the two still match; { confirmUrl: true } pins the new one.

const { ErrorResponse, asyncHandler, roleCan } = require('@srckube/service-core');
const { DownstreamError } = require('../lib/clients');
const {
  validateVariables,
  validateSecretName,
  validateSecretValue,
  secretContext,
  publicSettings,
  ENVIRONMENT_ID_RE,
  MAX_ITEMS
} = require('../lib/environmentSettings');

const NOT_CONFIGURED = 'Secret storage is not configured on this server';
const MAX_ATTEMPTS = 5;

/** Runs a crypto call; any failure becomes a 500 that names no value. */
function sealing(fn) {
  try {
    return fn();
  } catch (err) {
    if (/Credential encryption is misconfigured/.test(err.message)) return new ErrorResponse(NOT_CONFIGURED, 500);
    return new ErrorResponse('A secret could not be sealed', 500);
  }
}

function createEnvironmentSettingsControllers({ EnvironmentSettings, clients, auditFn, crypto, now = () => new Date() }) {
  const actor = (req) => req.kauth.grant.access_token.content.sub;
  const projectId = (req) => req.projectScope.projectId;
  const can = (req, action) => roleCan(req.projectScope.role, action);
  const filterFor = (req) => ({ projectId: projectId(req), environmentId: req.params.environmentId });
  const notFound = () => new ErrorResponse('Environment not found', 404);

  /** The releaseService environment, or an ErrorResponse. */
  async function environment(req) {
    try {
      const env = await clients.getEnvironment(req, req.params.environmentId);
      return env || notFound();
    } catch (err) {
      if (err instanceof DownstreamError) return new ErrorResponse(err.message, err.status);
      throw err;
    }
  }

  // Read, decide, write only if nobody wrote in between (rev), else retry.
  // decide(current) gets the stored document or the defaults, and returns the
  // fields to set or an ErrorResponse. Nothing is created when it refuses.
  async function change(req, decide) {
    const filter = filterFor(req);
    const sub = actor(req);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const stored = await EnvironmentSettings.findOne(filter);
      const current = stored || { protected: false, variables: [], secrets: [], rev: 0 };
      const set = decide(current);
      if (set instanceof ErrorResponse) return set;
      if (!stored) {
        try {
          const created = await EnvironmentSettings.create({ ...filter, ...set, rev: 1, createdBy: sub, updatedBy: sub });
          return { before: null, after: created };
        } catch (err) {
          if (err && err.code === 11000) continue;
          throw err;
        }
      }
      const before = publicSettings(stored, filter.environmentId);
      const after = await EnvironmentSettings.findOneAndUpdate({ ...filter, rev: stored.rev }, { ...set, rev: stored.rev + 1, updatedBy: sub }, { new: true });
      if (after) return { before, after };
    }
    return new ErrorResponse('The environment changed while saving; try again', 409);
  }

  const validId = (req, res, next) => (ENVIRONMENT_ID_RE.test(req.params.environmentId) ? next() : next(notFound()));

  const list = asyncHandler(async (req, res) => {
    const docs = await EnvironmentSettings.find({ projectId: projectId(req) }).sort({ environmentId: 1 }).limit(500);
    res.status(200).json({ success: true, count: docs.length, data: docs.map((d) => publicSettings(d, d.environmentId)) });
  });

  const getOne = asyncHandler(async (req, res) => {
    const doc = await EnvironmentSettings.findOne(filterFor(req));
    res.status(200).json({ success: true, data: publicSettings(doc, req.params.environmentId) });
  });

  const update = asyncHandler(async (req, res, next) => {
    const body = req.body || {};
    if (body.protected === undefined && body.variables === undefined && body.confirmUrl === undefined) {
      return next(new ErrorResponse('Send protected, variables or confirmUrl', 400));
    }
    if (body.protected !== undefined && typeof body.protected !== 'boolean') return next(new ErrorResponse('protected must be true or false', 400));
    if (body.confirmUrl !== undefined && body.confirmUrl !== true) return next(new ErrorResponse('confirmUrl must be true', 400));
    if (body.variables !== undefined) {
      const problem = validateVariables(body.variables);
      if (problem) return next(new ErrorResponse(problem, 400));
    }
    const env = await environment(req);
    if (env instanceof ErrorResponse) return next(env);

    const result = await change(req, (current) => {
      if (body.protected !== undefined && body.protected !== current.protected && !can(req, 'manage_secrets')) {
        return new ErrorResponse('Changing whether an environment is protected needs manage_secrets', 403);
      }
      if (body.variables !== undefined && current.protected && !can(req, 'run_protected_environments')) {
        return new ErrorResponse(`${env.name} is protected: changing its variables needs run_protected_environments`, 403);
      }
      const willBeProtected = body.protected !== undefined ? body.protected : current.protected;
      if (body.confirmUrl && !willBeProtected) return new ErrorResponse('Only a protected environment has a confirmed URL', 400);
      if (body.confirmUrl && !can(req, 'run_protected_environments')) {
        return new ErrorResponse(`Confirming ${env.name}'s URL needs run_protected_environments`, 403);
      }
      const set = {};
      if (body.protected !== undefined) set.protected = body.protected;
      if (body.confirmUrl || (body.protected === true && !current.protected)) set.url = env.url;
      if (body.variables !== undefined) set.variables = body.variables.map(({ name, value }) => ({ name, value }));
      return set;
    });
    if (result instanceof ErrorResponse) return next(result);
    const data = publicSettings(result.after, req.params.environmentId);
    // No summary: audit() stores a summary instead of before/after (GV-03 wants the change).
    await auditFn(req, { entityType: 'environment-settings', entityId: req.params.environmentId, action: 'update', before: result.before, after: data });
    res.status(200).json({ success: true, data });
  });

  const setSecret = asyncHandler(async (req, res, next) => {
    const { name } = req.params;
    const nameProblem = validateSecretName(name);
    if (nameProblem) return next(new ErrorResponse(nameProblem, 400));
    const value = (req.body || {}).value;
    const valueProblem = validateSecretValue(value);
    if (valueProblem) return next(new ErrorResponse(valueProblem, 400));
    const env = await environment(req);
    if (env instanceof ErrorResponse) return next(env);
    const sealed = sealing(() => crypto.encryptSecret(value, secretContext(projectId(req), req.params.environmentId, name)));
    if (sealed instanceof ErrorResponse) return next(sealed);

    const at = now();
    const sub = actor(req);
    const result = await change(req, (current) => {
      const others = Array.from(current.secrets).filter((s) => s.name !== name);
      if (others.length >= MAX_ITEMS) return new ErrorResponse(`An environment holds at most ${MAX_ITEMS} secrets`, 400);
      const keep = others.map(({ name: n, value: v, updatedAt, updatedBy }) => ({ name: n, value: v, updatedAt, updatedBy }));
      return { secrets: [...keep, { name, value: sealed, updatedAt: at, updatedBy: sub }] };
    });
    if (result instanceof ErrorResponse) return next(result);
    const data = publicSettings(result.after, req.params.environmentId);
    await auditFn(req, { entityType: 'environment-settings', entityId: req.params.environmentId, action: 'secret-set', after: data, summary: `Secret ${name} set on ${env.name}` });
    res.status(200).json({ success: true, data });
  });

  const deleteSecret = asyncHandler(async (req, res, next) => {
    const { name } = req.params;
    const result = await change(req, (current) => {
      const secrets = Array.from(current.secrets);
      if (!secrets.some((s) => s.name === name)) return new ErrorResponse(`No secret named ${name}`, 404);
      return { secrets: secrets.filter((s) => s.name !== name).map(({ name: n, value: v, updatedAt, updatedBy }) => ({ name: n, value: v, updatedAt, updatedBy })) };
    });
    if (result instanceof ErrorResponse) return next(result);
    const data = publicSettings(result.after, req.params.environmentId);
    await auditFn(req, { entityType: 'environment-settings', entityId: req.params.environmentId, action: 'secret-delete', after: data, summary: `Secret ${name} deleted` });
    res.status(200).json({ success: true, data });
  });

  return { validId, list, getOne, update, setSecret, deleteSecret };
}

module.exports = { createEnvironmentSettingsControllers, NOT_CONFIGURED };
