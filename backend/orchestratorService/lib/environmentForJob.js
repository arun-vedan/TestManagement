// AM-16 / EX-03: what a job (a run or a recording) takes from the
// environment it runs against: its base URL and variables as env, a check of
// protection, and the names of its secrets the spec uses (never their values).

const { ErrorResponse, roleCan } = require('@srckube/service-core');
const { specRequirements } = require('./specRequirements');
const { DownstreamError } = require('./clients');
const { ENVIRONMENT_ID_RE } = require('./environmentSettings');

function createEnvironmentResolver({ EnvironmentSettings, clients }) {
  // AM-16 / EX-03: what a job takes from the environment it runs against.
  // Returns { id, name, env, secretNames } or an ErrorResponse.
  return async function fromEnvironment(req, environmentId, bodyEnv, spec) {
    if (typeof environmentId !== 'string' || !ENVIRONMENT_ID_RE.test(environmentId)) return new ErrorResponse('Environment not found', 404);
    let environment;
    try {
      environment = await clients.getEnvironment(req, environmentId);
    } catch (err) {
      if (err instanceof DownstreamError) return new ErrorResponse(err.message, err.status);
      throw err;
    }
    if (!environment) return new ErrorResponse('Environment not found', 404);
    const settings = await EnvironmentSettings.findOne({ projectId: req.projectScope.projectId, environmentId });
    if (settings && settings.protected && !roleCan(req.projectScope.role, 'run_protected_environments')) {
      return new ErrorResponse(`${environment.name} is protected: running against it needs run_protected_environments`, 403);
    }
    if (settings && settings.protected && environment.url !== (settings.url || '')) {
      return new ErrorResponse(
        `${environment.name}'s URL changed since it was confirmed; someone with run_protected_environments must confirm it before it runs`,
        409
      );
    }
    const env = [];
    if (environment.url) env.push({ name: 'baseUrl', value: environment.url });
    if (settings) for (const { name, value } of settings.variables) env.push({ name, value });
    // A name the environment defines cannot be replaced on the job: the
    // environment's secrets go wherever its variables point.
    if (Array.isArray(bodyEnv)) {
      const clash = bodyEnv.find((x) => x && (x.name === 'baseUrl' || env.some((e) => e.name === x.name)));
      if (clash) return new ErrorResponse(`${clash.name} comes from the environment ${environment.name}; it cannot be set on the job`, 400);
    }
    const held = new Set(settings ? Array.from(settings.secrets, (s) => s.name) : []);
    const secretNames = [...specRequirements(spec).secrets].filter((n) => held.has(n));
    return {
      id: environmentId,
      numericId: environment.numericId,
      name: environment.name,
      env,
      secretNames,
      protectedAtQueue: Boolean(settings && settings.protected)
    };
  }
}

module.exports = { createEnvironmentResolver };
