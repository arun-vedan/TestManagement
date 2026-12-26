// Recording from a test case (RC-01, RC-05). A recording is a job of kind
// 'record' aimed at one runner the user picked: that agent opens a headed
// browser on the base URL, replays the first insertAfter steps, records, and
// hands back what it recorded. The browser then reviews and saves it with the
// user's own token, so no user credential ever reaches a runner.
//
// Every query is scoped to req.projectScope.projectId. The runner must belong
// to the project and be online now.

const { ErrorResponse, asyncHandler } = require('@srckube/service-core');
const { specRequirements } = require('../lib/specRequirements');
const { expireStale } = require('../lib/stale');
const { DownstreamError } = require('../lib/clients');
const { createEnvironmentResolver } = require('../lib/environmentForJob');
const { withGroupsExpanded } = require('../lib/groups');

const JOB_ID_RE = /^JOB-[0-9]+$/;
const TC_RE = /^TC-[0-9]+$/;
const RUNNER_ID_RE = /^RNR-[0-9]+$/;
const ONLINE_WITHIN_MS = 2 * 60 * 1000;
const FINISHED = ['passed', 'failed', 'cancelled', 'error'];

const isNamedValues = (v) =>
  Array.isArray(v) &&
  v.every((x) => x !== null && typeof x === 'object' && typeof x.name === 'string' && x.name.length > 0 && typeof x.value === 'string') &&
  new Set(v.map((x) => x.name)).size === v.length;

function createRecordingControllers({ Job, Runner, EnvironmentSettings, nextSequence, auditFn, clients, now = () => new Date() }) {
  const scoped = (req) => ({ projectId: req.projectScope.projectId });
  const actor = (req) => req.kauth.grant.access_token.content.sub;
  const notFound = () => new ErrorResponse('Recording not found', 404);
  const fromEnvironment = createEnvironmentResolver({ EnvironmentSettings, clients });
  const downstream = (err, next) => {
    if (err instanceof DownstreamError) return next(new ErrorResponse(err.message, err.status));
    return next(err);
  };

  const create = asyncHandler(async (req, res, next) => {
    const body = req.body || {};
    const { testCaseId, runnerId, application, environmentId, url } = body;
    if (typeof testCaseId !== 'string' || !TC_RE.test(testCaseId)) return next(new ErrorResponse('testCaseId must be a test case id such as TC-12', 400));
    if (typeof runnerId !== 'string' || !RUNNER_ID_RE.test(runnerId)) return next(new ErrorResponse('runnerId must name the runner to record on, such as RNR-3', 400));
    if (typeof application !== 'string' || application.trim().length === 0 || application.length > 100) {
      return next(new ErrorResponse('application must be text of 1 to 100 characters', 400));
    }
    if (environmentId === undefined && url === undefined) return next(new ErrorResponse('Send url or environmentId: where the browser opens', 400));
    if (environmentId !== undefined && url !== undefined) return next(new ErrorResponse('Send either url or environmentId, not both', 400));
    if (url !== undefined && (typeof url !== 'string' || !/^https?:\/\/\S+$/.test(url) || url.length > 2000)) {
      return next(new ErrorResponse('url must start with http:// or https://', 400));
    }
    const data = body.data === undefined ? [] : body.data;
    if (!isNamedValues(data)) return next(new ErrorResponse('data must be a list of { name, value } with text values and no repeated names', 400));

    const runner = await Runner.findOne({ ...scoped(req), runnerId });
    if (!runner) return next(new ErrorResponse('Runner not found', 404));
    // Review I3: a recording opens a browser on that machine and sends back what
    // is typed there, so it runs only on a local agent the requester registered.
    if (runner.kind !== 'local') return next(new ErrorResponse(`${runner.name} is a ${runner.kind} runner; record on a local agent`, 400));
    if (runner.createdBy !== actor(req)) return next(new ErrorResponse(`${runner.name} is not yours: record on your own local agent`, 403));
    const seen = runner.lastSeenAt ? new Date(runner.lastSeenAt).getTime() : 0;
    if (runner.status !== 'online' || now().getTime() - seen > ONLINE_WITHIN_MS) {
      return next(new ErrorResponse(`${runner.name} is not online: start the srckube agent on it, then try again`, 409));
    }

    let stored;
    let summary;
    let existing;
    try {
      summary = await clients.getTestCaseSummary(req, testCaseId);
      if (!summary) return next(new ErrorResponse(`No test case ${testCaseId} in this project`, 404));
      stored = await clients.getTestVersion(req, testCaseId);
      if (stored && stored.spec.application !== application) {
        return next(new ErrorResponse(`${testCaseId}'s automated test is for ${stored.spec.application}; record in that application`, 400));
      }
      existing = await clients.listElements(req, application);
    } catch (err) {
      return downstream(err, next);
    }
    const spec = stored ? stored.spec : { spec: 'srckube/v1', testCase: testCaseId, application, steps: [] };
    const stepCount = spec.steps.length;
    const insertAfter = body.insertAfter === undefined ? stepCount : body.insertAfter;
    if (!Number.isInteger(insertAfter) || insertAfter < 0 || insertAfter > stepCount) {
      return next(new ErrorResponse(`insertAfter must be a step number from 0 to ${stepCount}`, 400));
    }

    // RC-05: the steps replayed before recording must be runnable here. Step
    // groups among them are expanded for the replay (AD-05); the stored spec
    // keeps its useGroup steps for the merge.
    let prefix = { ...spec, steps: spec.steps.slice(0, insertAfter) };
    let replaySteps;
    if (prefix.steps.some((st) => st && st.useGroup)) {
      let expanded;
      try {
        expanded = await withGroupsExpanded(req, prefix, clients);
      } catch (err) {
        return downstream(err, next);
      }
      if (expanded.error) return next(new ErrorResponse(expanded.error, 400));
      prefix = expanded.spec;
      replaySteps = expanded.spec.steps;
    }
    const needs = specRequirements(prefix);
    const known = new Set(existing.map((e) => e.name));
    for (const name of needs.elements) if (!known.has(name)) return next(new ErrorResponse(`${name} is used before step ${insertAfter + 1} but is not in the object repository`, 400));
    for (const name of needs.data) if (!data.some((x) => x.name === name)) return next(new ErrorResponse(`No value for data.${name}: the steps replayed first need it`, 400));

    let env = [];
    let environment = null;
    if (environmentId !== undefined) {
      environment = await fromEnvironment(req, environmentId, [], prefix);
      if (environment instanceof ErrorResponse) return next(environment);
      env = environment.env;
      if (!env.some((e) => e.name === 'baseUrl')) return next(new ErrorResponse(`${environment.name} has no URL to open`, 400));
    } else {
      env = [{ name: 'baseUrl', value: url }];
    }
    for (const name of needs.env) if (!env.some((x) => x.name === name)) return next(new ErrorResponse(`No value for env.${name}: the steps replayed first need it`, 400));
    const baseUrl = env.find((e) => e.name === 'baseUrl').value;

    const id = await nextSequence();
    const sub = actor(req);
    const created = await Job.create({
      id,
      jobId: `JOB-${id}`,
      projectId: req.projectScope.projectId,
      kind: 'record',
      targetRunnerId: runner.runnerId,
      status: 'queued',
      spec,
      elements: existing.map(({ name, locators }) => ({ name, locators })),
      env: env.map(({ name, value }) => ({ name, value })),
      data: data.map(({ name, value }) => ({ name, value })),
      browser: 'chromium',
      testCaseId,
      testCaseSummary: summary,
      ...(stored ? { automationVersion: stored.version } : {}),
      record: { application, url: baseUrl, insertAfter, baseVersion: stored ? stored.version : 0, ...(replaySteps ? { replaySteps } : {}) },
      recordedLines: [],
      ...(environment ? { environmentId: environment.id, environmentName: environment.name, secretNames: environment.secretNames, protectedAtQueue: environment.protectedAtQueue } : {}),
      requiredCapabilities: [],
      queuedAt: now(),
      createdBy: sub,
      updatedBy: sub
    });
    await auditFn(req, { entityType: 'recording', entityId: created.jobId, action: 'create', after: { testCaseId, runnerId: runner.runnerId, application, insertAfter, environmentId: environmentId || null } });
    res.status(201).json({ success: true, data: created.toJSON() });
  });

  const findOwn = (req) => (JOB_ID_RE.test(req.params.jobId) ? Job.findOne({ ...scoped(req), jobId: req.params.jobId, kind: 'record' }) : null);

  const getOne = asyncHandler(async (req, res, next) => {
    await expireStale(Job, scoped(req), now());
    const job = await findOwn(req);
    if (!job) return next(notFound());
    res.status(200).json({ success: true, data: job });
  });

  // Stop keeps what was recorded. Nobody has started a queued one, so it is cancelled.
  const stop = asyncHandler(async (req, res, next) => {
    const job = await findOwn(req);
    if (!job) return next(notFound());
    if (FINISHED.includes(job.status)) return next(new ErrorResponse(`${job.jobId} has already finished`, 409));
    const filter = { ...scoped(req), jobId: job.jobId, kind: 'record' };
    const sub = actor(req);
    let updated = await Job.findOneAndUpdate({ ...filter, status: 'queued' }, { status: 'cancelled', finishedAt: now(), updatedBy: sub }, { new: true });
    if (!updated) updated = await Job.findOneAndUpdate({ ...filter, status: 'running' }, { stopRequested: true, updatedBy: sub }, { new: true });
    if (!updated) return next(new ErrorResponse(`${job.jobId} changed while stopping; try again`, 409));
    await auditFn(req, { entityType: 'recording', entityId: job.jobId, action: 'stop', after: { status: updated.status } });
    res.status(200).json({ success: true, data: updated });
  });

  return { create, getOne, stop };
}

module.exports = { createRecordingControllers };
