// Queueing, reading and cancelling jobs (EX-05, EX-06). Every query is scoped
// to req.projectScope.projectId; create takes only spec, elements, env, data
// and browser from the body, and derives everything else.
//
// A job is queued either inline, { spec, elements, env, data, browser }, or
// from a stored test, { testCaseId, version?, env, data, browser }: then the
// spec comes from automationService and the current locators from objectRepo,
// both asked with the caller's own token, and the job is a snapshot of them.
//
// Either way it may name an environmentId (AM-16, EX-03): then env starts with
// the environment's baseUrl and variables, a protected environment needs
// run_protected_environments, and the job records which of the environment's
// secrets the spec uses, never their values.
//
// A stored test may also name testExecutionId (RS-01): an existing run whose
// row for that test case its result fills once it finishes.

const { ErrorResponse, asyncHandler, roleCan } = require('@srckube/service-core');
const { validateSpec } = require('@srckube/automation-spec');
const { specRequirements } = require('../lib/specRequirements');
const { expireStale } = require('../lib/stale');
const { DownstreamError } = require('../lib/clients');
const { ENVIRONMENT_ID_RE } = require('../lib/environmentSettings');

const JOB_ID_RE = /^JOB-[0-9]+$/;
const TC_RE = /^TC-[0-9]+$/;
const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;
const WEB_KEYWORDS = ['open', 'click', 'fill', 'select', 'press', 'expect'];
const STRATEGIES = ['role', 'testId', 'label', 'text', 'css', 'xpath'];
const BROWSERS = ['chromium', 'firefox', 'webkit'];
const FINISHED = ['passed', 'failed', 'cancelled', 'error'];

const uniqueNames = (list) => new Set(list.map((x) => x.name)).size === list.length;
const isNamedValues = (v) =>
  Array.isArray(v) &&
  v.every((x) => x !== null && typeof x === 'object' && typeof x.name === 'string' && x.name.length > 0 && typeof x.value === 'string') &&
  uniqueNames(v);
const isNamedElements = (v) =>
  Array.isArray(v) && v.every((x) => x !== null && typeof x === 'object' && typeof x.name === 'string' && x.name.length > 0) && uniqueNames(v);
const toMap = (list, key) => Object.fromEntries(list.map((x) => [x.name, x[key]]));

const isLocator = (l) =>
  l !== null &&
  typeof l === 'object' &&
  STRATEGIES.includes(l.strategy) &&
  typeof l.value === 'string' &&
  l.value.length > 0 &&
  (l.name === undefined || typeof l.name === 'string');

/** Returns an error message, or null when the job can run. */
function checkRunnable({ spec, elements, env, data, browser }) {
  const needs = specRequirements(spec);
  const bad = needs.keywords.findIndex((k) => !WEB_KEYWORDS.includes(k));
  if (bad !== -1) return `Step ${bad + 1} (${needs.keywords[bad]}) cannot run on a web runner yet`;
  if (!isNamedElements(elements)) return 'elements must be a list of { name, locators } with no repeated names';
  const locatorsByName = toMap(elements, 'locators');
  for (const name of needs.elements) {
    const locators = locatorsByName[name];
    if (locators === undefined) return `Element ${name} has no locators in elements`;
    if (!Array.isArray(locators) || locators.length === 0 || !locators.every(isLocator)) {
      return `Element ${name} needs a list of locators, each with a strategy (${STRATEGIES.join(', ')}) and a value`;
    }
  }
  if (!isNamedValues(env)) return 'env must be a list of { name, value } with text values and no repeated names';
  if (!isNamedValues(data)) return 'data must be a list of { name, value } with text values and no repeated names';
  for (const name of needs.env) if (!env.some((x) => x.name === name)) return `No value for env.${name}`;
  for (const name of needs.data) if (!data.some((x) => x.name === name)) return `No value for data.${name}`;
  if (!BROWSERS.includes(browser)) return `browser must be one of ${BROWSERS.join(', ')}`;
  return null;
}

function createJobControllers({ Job, EnvironmentSettings, nextSequence, auditFn, clients, now = () => new Date() }) {
  const notFound = () => new ErrorResponse('Job not found', 404);
  const actor = (req) => req.kauth.grant.access_token.content.sub;
  const scoped = (req) => ({ projectId: req.projectScope.projectId });

  /** { spec, elements, testCaseId, automationVersion } for a stored test, or an ErrorResponse. */
  async function fromStoredTest(req, body) {
    const { testCaseId, version } = body;
    if (typeof testCaseId !== 'string' || !TC_RE.test(testCaseId)) return new ErrorResponse('testCaseId must be a test case id such as TC-12', 400);
    if (version !== undefined && (!Number.isInteger(version) || version < 1)) return new ErrorResponse('version must be a whole number from 1', 400);
    try {
      const stored = await clients.getTestVersion(req, testCaseId, version);
      if (!stored) {
        return new ErrorResponse(version === undefined ? `${testCaseId} has no automated test` : `${testCaseId} has no version ${version}`, 404);
      }
      const names = [...specRequirements(stored.spec).elements];
      let elements = [];
      if (names.length > 0) {
        const resolved = await clients.resolveElements(req, stored.spec.application, names);
        if (resolved.missing.length > 0) {
          return new ErrorResponse(`Element ${resolved.missing[0]} is not in the object repository for ${stored.spec.application}`, 400);
        }
        elements = resolved.elements;
      }
      // RS-01: the summary only labels the result's run row, so a failure to
      // read it never stops the queue.
      const testCaseSummary = await clients.getTestCaseSummary(req, testCaseId).catch(() => null);
      return { spec: stored.spec, elements, testCaseId, automationVersion: stored.version, ...(testCaseSummary ? { testCaseSummary } : {}) };
    } catch (err) {
      if (err instanceof DownstreamError) return new ErrorResponse(err.message, err.status);
      throw err;
    }
  }

  // AM-16 / EX-03: what a job takes from the environment it runs against.
  // Returns { id, name, env, secretNames } or an ErrorResponse.
  async function fromEnvironment(req, environmentId, bodyEnv, spec) {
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

  // RS-01: a run named for the result must exist in the project, read with the
  // caller's token, and already hold this test case's row (iteration 0).
  // Returns { id, name } or an ErrorResponse.
  async function intoRun(req, runId, testCaseId) {
    if (typeof runId !== 'string' || !OBJECT_ID_RE.test(runId)) return new ErrorResponse('Run not found', 404);
    let run;
    try {
      run = await clients.getRun(req, runId);
    } catch (err) {
      if (err instanceof DownstreamError) return new ErrorResponse(err.message, err.status);
      throw err;
    }
    if (!run) return new ErrorResponse('Run not found', 404);
    if (!run.rows.some((r) => r.testCaseId === testCaseId && r.iterationIndex === 0)) {
      return new ErrorResponse(`${run.name} has no row for ${testCaseId}`, 400);
    }
    return { id: run.id, name: run.name };
  }

  const create = asyncHandler(async (req, res, next) => {
    const body = req.body || {};
    if (body.testExecutionId !== undefined && body.testCaseId === undefined) {
      return next(new ErrorResponse('testExecutionId needs a stored test (testCaseId)', 400));
    }
    let source = { spec: body.spec, elements: body.elements };
    if (body.testCaseId !== undefined) {
      if (body.spec !== undefined) return next(new ErrorResponse('Send either spec or testCaseId, not both', 400));
      const stored = await fromStoredTest(req, body);
      if (stored instanceof ErrorResponse) return next(stored);
      source = stored;
    }
    const spec = source.spec;
    const validation = validateSpec(spec);
    if (!validation.valid) {
      return res.status(400).json({ success: false, error: 'The test is not a valid srckube/v1 spec', errors: validation.errors });
    }
    let environment = null;
    if (body.environmentId !== undefined) {
      environment = await fromEnvironment(req, body.environmentId, body.env, spec);
      if (environment instanceof ErrorResponse) return next(environment);
    }
    let run = null;
    if (body.testExecutionId !== undefined) {
      run = await intoRun(req, body.testExecutionId, source.testCaseId);
      if (run instanceof ErrorResponse) return next(run);
    }
    const bodyEnv = body.env === undefined ? [] : body.env;
    const job = {
      spec,
      elements: source.elements === undefined ? [] : source.elements,
      env: environment && Array.isArray(bodyEnv) ? [...environment.env, ...bodyEnv] : bodyEnv,
      data: body.data === undefined ? [] : body.data,
      browser: body.browser === undefined ? 'chromium' : body.browser
    };
    const problem = checkRunnable(job);
    if (problem) return next(new ErrorResponse(problem, 400));

    // Keep only the fields the job needs, so nothing else in the body is stored.
    job.elements = job.elements.map(({ name, locators }) => ({ name, locators: locators.map(({ strategy, value, name: n }) => ({ strategy, value, ...(n !== undefined ? { name: n } : {}) })) }));
    job.env = job.env.map(({ name, value }) => ({ name, value }));
    job.data = job.data.map(({ name, value }) => ({ name, value }));
    const id = await nextSequence();
    const sub = actor(req);
    const created = await Job.create({
      ...job,
      id,
      jobId: `JOB-${id}`,
      projectId: req.projectScope.projectId,
      status: 'queued',
      requiredCapabilities: ['engine:playwright', `browser:${job.browser}`],
      ...(source.testCaseId ? { testCaseId: source.testCaseId, automationVersion: source.automationVersion } : {}),
      ...(source.testCaseSummary ? { testCaseSummary: source.testCaseSummary } : {}),
      ...(run ? { testExecutionId: run.id, runName: run.name } : {}),
      ...(environment && Number.isInteger(environment.numericId) ? { environmentNumericId: environment.numericId } : {}),
      ...(environment
        ? { environmentId: environment.id, environmentName: environment.name, secretNames: environment.secretNames, protectedAtQueue: environment.protectedAtQueue }
        : {}),
      queuedAt: now(),
      createdBy: sub,
      updatedBy: sub
    });
    const data = created.toJSON();
    await auditFn(req, { entityType: 'job', entityId: created.jobId, action: 'create', after: data });
    res.status(201).json({ success: true, data });
  });

  const list = asyncHandler(async (req, res) => {
    await expireStale(Job, scoped(req), now());
    const filter = scoped(req);
    if (typeof req.query.status === 'string') filter.status = req.query.status;
    const jobs = await Job.find(filter).sort({ id: -1 }).limit(200);
    res.status(200).json({ success: true, count: jobs.length, data: jobs });
  });

  const getOne = asyncHandler(async (req, res, next) => {
    if (!JOB_ID_RE.test(req.params.jobId)) return next(notFound());
    await expireStale(Job, scoped(req), now());
    const job = await Job.findOne({ ...scoped(req), jobId: req.params.jobId });
    if (!job) return next(notFound());
    res.status(200).json({ success: true, data: job });
  });

  // A queued job is cancelled at once; a running one is asked to stop, and the
  // runner learns it in the reply to its next step report (EX-06).
  const cancel = asyncHandler(async (req, res, next) => {
    if (!JOB_ID_RE.test(req.params.jobId)) return next(notFound());
    const filter = { ...scoped(req), jobId: req.params.jobId };
    const sub = actor(req);
    let job = await Job.findOneAndUpdate({ ...filter, status: 'queued' }, { status: 'cancelled', finishedAt: now(), updatedBy: sub }, { new: true });
    if (!job) job = await Job.findOneAndUpdate({ ...filter, status: 'running' }, { cancelRequested: true, updatedBy: sub }, { new: true });
    if (!job) {
      const existing = await Job.findOne(filter);
      if (!existing) return next(notFound());
      if (FINISHED.includes(existing.status)) return next(new ErrorResponse(`${existing.jobId} has already finished`, 409));
      return next(new ErrorResponse(`${existing.jobId} changed while cancelling; try again`, 409));
    }
    await auditFn(req, { entityType: 'job', entityId: job.jobId, action: 'cancel', after: { status: job.status, cancelRequested: job.cancelRequested } });
    res.status(200).json({ success: true, data: job });
  });

  return { create, list, getOne, cancel };
}

module.exports = { createJobControllers, checkRunnable, JOB_ID_RE };
