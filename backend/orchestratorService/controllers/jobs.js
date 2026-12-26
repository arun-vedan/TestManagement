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

const { ErrorResponse, asyncHandler } = require('@srckube/service-core');
const { validateSpec } = require('@srckube/automation-spec');
const { specRequirements } = require('../lib/specRequirements');
const { expireStale } = require('../lib/stale');
const { DownstreamError } = require('../lib/clients');
const { createEnvironmentResolver } = require('../lib/environmentForJob');
const { withGroupsExpanded } = require('../lib/groups');

const JOB_ID_RE = /^JOB-[0-9]+$/;
const TC_RE = /^TC-[0-9]+$/;
const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;
// Phase 1 added expectUrl, expectTitle, wait and capture (AD-04, AD-06, AD-07).
const WEB_KEYWORDS = ['open', 'click', 'fill', 'select', 'press', 'expect', 'expectUrl', 'expectTitle', 'wait', 'capture'];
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

const LOCALE_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const MAX_DATA_ROWS = 100;

/** PB-04: { headed, viewport, locale } from the body, or { error }. */
function runOptions(body) {
  const out = {};
  if (body.headed !== undefined) {
    if (typeof body.headed !== 'boolean') return { error: 'headed must be true or false' };
    out.headed = body.headed;
  }
  if (body.viewport !== undefined) {
    const v = body.viewport;
    const ok = (n) => Number.isInteger(n) && n >= 320 && n <= 3840;
    if (!v || typeof v !== 'object' || !ok(v.width) || !ok(v.height)) return { error: 'viewport must be { width, height }, each a whole number from 320 to 3840' };
    out.viewport = { width: v.width, height: v.height };
  }
  if (body.locale !== undefined) {
    if (typeof body.locale !== 'string' || !LOCALE_RE.test(body.locale)) return { error: 'locale must be a language tag such as en-GB' };
    out.locale = body.locale;
  }
  return { options: out };
}

/** Returns an error message, or null when the job can run. */
function checkRunnable({ spec, elements, env, data, browser }) {
  const needs = specRequirements(spec);
  if (needs.keywords.includes('useGroup')) return 'Step groups run from a saved test: save the test, then run it';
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
      // AD-05: groups expand here, with the caller's token, before elements are resolved.
      const expanded = await withGroupsExpanded(req, stored.spec, clients);
      if (expanded.error) return new ErrorResponse(expanded.error, 400);
      stored.spec = expanded.spec;
      stored.groupVersions = expanded.groupVersions;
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
      return {
        spec: stored.spec,
        elements,
        testCaseId,
        automationVersion: stored.version,
        ...(stored.groupVersions && stored.groupVersions.length ? { groupVersions: stored.groupVersions } : {}),
        ...(testCaseSummary ? { testCaseSummary } : {})
      };
    } catch (err) {
      if (err instanceof DownstreamError) return new ErrorResponse(err.message, err.status);
      throw err;
    }
  }

  const fromEnvironment = createEnvironmentResolver({ EnvironmentSettings, clients });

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
    // PB-06: an iteration the run lacks gets its row when the result arrives, so
    // only the case itself must be in the run.
    if (!run.rows.some((r) => r.testCaseId === testCaseId)) {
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
    const opts = runOptions(body);
    if (opts.error) return next(new ErrorResponse(opts.error, 400));

    // PB-06: one job per dataset row, sharing a batch. Without dataRows, one job.
    let iterations = [null];
    if (body.dataRows !== undefined) {
      if (!source.testCaseId) return next(new ErrorResponse('dataRows needs a stored test (testCaseId)', 400));
      if (body.data !== undefined) return next(new ErrorResponse('Send either data or dataRows, not both', 400));
      if (body.dataRows !== 'all' && !(Array.isArray(body.dataRows) && body.dataRows.length > 0 && body.dataRows.every((n) => Number.isInteger(n) && n >= 0))) {
        return next(new ErrorResponse('dataRows must be "all" or a list of row numbers from 0', 400));
      }
      let dataset;
      try {
        dataset = await clients.getTestCaseDataset(req, source.testCaseId);
      } catch (err) {
        if (err instanceof DownstreamError) return next(new ErrorResponse(err.message, err.status));
        throw err;
      }
      if (!dataset) return next(new ErrorResponse(`${source.testCaseId} has no dataset to take rows from`, 400));
      const numbers = body.dataRows === 'all' ? dataset.rows.map((_r, i) => i) : [...new Set(body.dataRows)];
      if (numbers.length > MAX_DATA_ROWS) return next(new ErrorResponse(`At most ${MAX_DATA_ROWS} rows run at once`, 400));
      const past = numbers.find((n) => n >= dataset.rows.length);
      if (past !== undefined) return next(new ErrorResponse(`${source.testCaseId}'s dataset has no row ${past} (it has ${dataset.rows.length})`, 400));
      if (numbers.length === 0) return next(new ErrorResponse(`${source.testCaseId}'s dataset has no rows`, 400));
      iterations = numbers.map((n) => ({ index: n, values: dataset.columns.map((name, c) => ({ name, value: String(dataset.rows[n][c] ?? '') })) }));
    }

    const bodyEnv = body.env === undefined ? [] : body.env;
    const base = {
      spec,
      elements: source.elements === undefined ? [] : source.elements,
      env: environment && Array.isArray(bodyEnv) ? [...environment.env, ...bodyEnv] : bodyEnv,
      browser: body.browser === undefined ? 'chromium' : body.browser
    };
    const jobs = [];
    for (const it of iterations) {
      const job = { ...base, data: it ? it.values : body.data === undefined ? [] : body.data };
      const problem = checkRunnable(job);
      if (problem) return next(new ErrorResponse(it ? `Row ${it.index} ${problem.replace(/^No value for/, 'has no value for')}` : problem, 400));
      jobs.push(job);
    }

    // Keep only the fields the job needs, so nothing else in the body is stored.
    const cleanElements = base.elements.map(({ name, locators }) => ({ name, locators: locators.map(({ strategy, value, name: n }) => ({ strategy, value, ...(n !== undefined ? { name: n } : {}) })) }));
    const cleanEnv = base.env.map(({ name, value }) => ({ name, value }));
    const sub = actor(req);
    const createdJobs = [];
    let batchId;
    try {
      for (let i = 0; i < jobs.length; i += 1) {
        const it = iterations[i];
        const job = { ...jobs[i], elements: cleanElements, env: cleanEnv, data: jobs[i].data.map(({ name, value }) => ({ name, value })) };
        const id = await nextSequence();
        if (it && !batchId) batchId = `BAT-${id}`;
        createdJobs.push(await createOne(job, id, it, batchId));
      }
    } catch (err) {
      // Review I5: a batch is all or nothing. Jobs already queued are cancelled
      // (still queued, so no runner has them) before the error is passed on.
      for (const made of createdJobs) {
        await Job.findOneAndUpdate(
          { ...scoped(req), jobId: made.jobId, status: 'queued' },
          { status: 'cancelled', finishedAt: now(), error: { kind: 'error', message: 'The run could not be queued in full' } }
        ).catch(() => undefined);
      }
      throw err;
    }
    const data = createdJobs[0].toJSON();
    for (const created of createdJobs) await auditFn(req, { entityType: 'job', entityId: created.jobId, action: 'create', after: created.toJSON() });
    res.status(201).json({ success: true, data, ...(batchId ? { batchId, jobs: createdJobs.map((j) => j.toJSON()) } : {}) });

    function createOne(job, id, it, batch) {
      return Job.create({
      ...job,
      ...opts.options,
      ...(it ? { batchId: batch, iterationIndex: it.index, iterationValues: it.values } : {}),
      id,
      jobId: `JOB-${id}`,
      projectId: req.projectScope.projectId,
      status: 'queued',
      requiredCapabilities: ['engine:playwright', `browser:${job.browser}`],
      ...(source.testCaseId ? { testCaseId: source.testCaseId, automationVersion: source.automationVersion } : {}),
      ...(source.groupVersions ? { groupVersions: source.groupVersions } : {}),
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
    }
  });

  const list = asyncHandler(async (req, res) => {
    await expireStale(Job, scoped(req), now());
    const filter = scoped(req);
    if (typeof req.query.status === 'string') filter.status = req.query.status;
    if (typeof req.query.batchId === 'string') filter.batchId = req.query.batchId;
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
