// Queueing, reading and cancelling jobs (EX-05, EX-06). Every query is scoped
// to req.projectScope.projectId; create takes only spec, elements, env, data
// and browser from the body, and derives everything else.

const { ErrorResponse, asyncHandler } = require('@srckube/service-core');
const { validateSpec } = require('@srckube/automation-spec');
const { specRequirements } = require('../lib/specRequirements');
const { expireStale } = require('../lib/stale');

const JOB_ID_RE = /^JOB-[0-9]+$/;
const WEB_KEYWORDS = ['open', 'click', 'fill', 'expect'];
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

function createJobControllers({ Job, nextSequence, auditFn, now = () => new Date() }) {
  const notFound = () => new ErrorResponse('Job not found', 404);
  const actor = (req) => req.kauth.grant.access_token.content.sub;
  const scoped = (req) => ({ projectId: req.projectScope.projectId });

  const create = asyncHandler(async (req, res, next) => {
    const body = req.body || {};
    const spec = body.spec;
    const validation = validateSpec(spec);
    if (!validation.valid) {
      return res.status(400).json({ success: false, error: 'The test is not a valid srckube/v1 spec', errors: validation.errors });
    }
    const job = {
      spec,
      elements: body.elements === undefined ? [] : body.elements,
      env: body.env === undefined ? [] : body.env,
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
