// The agent protocol (EX-05, EX-07). Every query is scoped to the runner's
// own project, taken from its registration (req.runner), never from a header
// or body. A runner may write only to a job it claimed and that is still
// running; anything else is 409, so a runner of another project cannot even
// learn whether a job id exists.

const { ErrorResponse, asyncHandler } = require('@srckube/service-core');
const { expireStale } = require('../lib/stale');
const { secretContext } = require('../lib/environmentSettings');
const { decodeRecording } = require('../lib/recording');

// Stored as lists (names contain dots); the agent gets maps keyed by name.
const toMap = (list, key) => Object.fromEntries(list.map((x) => [x.name, x[key]]));

const JOB_ID_RE = /^JOB-[0-9]+$/;
const FINAL_STATUSES = ['passed', 'failed', 'cancelled', 'error'];
const MAX_EVIDENCE = 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isError = (e) => e !== null && typeof e === 'object' && typeof e.kind === 'string' && typeof e.message === 'string' && e.message.length <= 2000;

function stepProblem(s) {
  if (!s || typeof s !== 'object') return 'A step report needs a body';
  if (!Number.isInteger(s.index) || s.index < 0) return 'index must be a whole number from 0';
  if (typeof s.keyword !== 'string' || !s.keyword) return 'keyword is required';
  if (typeof s.summary !== 'string' || s.summary.length > 500) return 'summary must be text of at most 500 characters';
  if (!['passed', 'failed'].includes(s.status)) return 'status must be passed or failed';
  if (typeof s.durationMs !== 'number' || s.durationMs < 0) return 'durationMs must be a number from 0';
  if (s.error !== undefined && !isError(s.error)) return 'error must have a kind and a message of at most 2000 characters';
  return null;
}

function evidenceProblem(evidence) {
  if (evidence === undefined) return null;
  if (!Array.isArray(evidence) || evidence.length > MAX_EVIDENCE) return `evidence must be a list of at most ${MAX_EVIDENCE} items`;
  const ok = evidence.every(
    (e) =>
      e &&
      e.kind === 'screenshot' &&
      typeof e.name === 'string' &&
      e.name.length > 0 &&
      e.name.length <= 200 &&
      typeof e.contentType === 'string' &&
      typeof e.bytes === 'number' &&
      e.bytes >= 0
  );
  return ok ? null : 'each evidence item needs kind screenshot, a name, a contentType and bytes';
}

function createAgentControllers({ Job, EnvironmentSettings, crypto, pollMs = 250, maxWaitMs = 25000, now = () => new Date(), onFinished }) {
  const notRunning = (jobId) => new ErrorResponse(`${jobId} is not running on this runner`, 409);
  const owned = (req) => ({ projectId: req.runner.projectId, jobId: req.params.jobId, runnerId: req.runner.runnerId, status: 'running' });

  const heartbeat = asyncHandler(async (req, res) => {
    const { runnerId, projectId, capabilities } = req.runner;
    res.status(200).json({ success: true, data: { runnerId, projectId, capabilities: [...capabilities] } });
  });

  // One atomic step: the oldest queued job in the runner's project none of
  // whose required capabilities the runner lacks. Matching in the query, not
  // after it, means jobs no runner here can take never hide the ones it can.
  // Of two runners racing for one job, the database lets exactly one win.
  function tryClaim(runner, canRecord) {
    const at = now();
    return Job.findOneAndUpdate(
      {
        projectId: runner.projectId,
        status: 'queued',
        // Review I1: an agent older than recording would run a record job as a
        // test, so record jobs go only to agents that say they can record.
        ...(canRecord ? {} : { kind: { $ne: 'record' } }),
        // RC-01 / AM-06: a personal runner takes only its own record jobs.
        ...(runner.personal ? { kind: 'record' } : {}),
        // RC-01: a record job goes only to the runner the user picked.
        targetRunnerId: { $in: [null, runner.runnerId] },
        requiredCapabilities: { $not: { $elemMatch: { $nin: [...runner.capabilities] } } }
      },
      { status: 'running', runnerId: runner.runnerId, startedAt: at, lastReportAt: at },
      { sort: { queuedAt: 1, id: 1 }, new: true }
    );
  }

  // Undo a claim nobody will run: the job goes back to the queue untouched.
  function release(job, runner) {
    return Job.findOneAndUpdate(
      { _id: job._id, status: 'running', runnerId: runner.runnerId },
      { status: 'queued', runnerId: null, startedAt: null, lastReportAt: null }
    );
  }

  // Long-poll: answer as soon as there is work, or 204 once waitMs runs out.
  // An agent that stops while waiting (Ctrl-C, restart, lost network) must not
  // claim a job it will never run, so the wait ends when the connection does.
  // (req.aborted stays false once express.json() has read the body; the
  // response's close event is what reports a client that went away.)
  const claim = asyncHandler(async (req, res) => {
    const requested = Number((req.body || {}).waitMs);
    const kinds = (req.body || {}).kinds;
    const canRecord = Array.isArray(kinds) && kinds.includes('record');
    const waitMs = Number.isFinite(requested) ? Math.min(Math.max(requested, 0), maxWaitMs) : 0;
    const deadline = Date.now() + waitMs;
    let gone = false;
    res.on('close', () => {
      if (!res.writableEnded) gone = true;
    });
    await expireStale(Job, { projectId: req.runner.projectId }, now());
    for (;;) {
      if (gone) return undefined;
      const job = await tryClaim(req.runner, canRecord);
      if (job && (gone || req.socket.destroyed)) {
        await release(job, req.runner);
        return undefined;
      }
      if (job) {
        const { jobId, spec, elements, env, data, browser, secretNames, kind, record, testCaseId, headed, viewport, locale } = job.toJSON();
        return res.status(200).json({
          success: true,
          data: {
            jobId,
            kind: kind || 'run',
            spec,
            elements: toMap(elements, 'locators'),
            env: toMap(env, 'value'),
            data: toMap(data, 'value'),
            browser,
            secretNames: secretNames || [],
            // PB-04: absent means the runner's own defaults.
            ...(headed !== undefined ? { headed } : {}),
            ...(viewport ? { viewport } : {}),
            ...(locale ? { locale } : {}),
            ...(kind === 'record' ? { record, testCaseId } : {})
          }
        });
      }
      const left = deadline - Date.now();
      if (left <= 0) return res.status(204).end();
      await sleep(Math.min(pollMs, left));
    }
  });

  const reportStep = asyncHandler(async (req, res, next) => {
    if (!JOB_ID_RE.test(req.params.jobId)) return next(notRunning(req.params.jobId));
    const problem = stepProblem(req.body);
    if (problem) return next(new ErrorResponse(problem, 400));
    const { index, keyword, summary, status, durationMs, error } = req.body;
    const job = await Job.findOneAndUpdate(
      owned(req),
      { $push: { steps: { index, keyword, summary, status, durationMs, ...(error ? { error: { kind: error.kind, message: error.message } } : {}) } }, lastReportAt: now() },
      { new: true }
    );
    if (!job) return next(notRunning(req.params.jobId));
    res.status(200).json({ success: true, data: { cancel: Boolean(job.cancelRequested) } });
  });

  const complete = asyncHandler(async (req, res, next) => {
    if (!JOB_ID_RE.test(req.params.jobId)) return next(notRunning(req.params.jobId));
    const body = req.body || {};
    if (!FINAL_STATUSES.includes(body.status)) return next(new ErrorResponse(`status must be one of ${FINAL_STATUSES.join(', ')}`, 400));
    if (body.error !== undefined && !isError(body.error)) return next(new ErrorResponse('error must have a kind and a message of at most 2000 characters', 400));
    const evidenceIssue = evidenceProblem(body.evidence);
    if (evidenceIssue) return next(new ErrorResponse(evidenceIssue, 400));

    const current = await Job.findOne(owned(req));
    if (!current) return next(notRunning(req.params.jobId));
    // A user's cancel wins over what the agent reports, except a real error.
    const status = current.cancelRequested && body.status !== 'error' ? 'cancelled' : body.status;
    const isRecord = current.kind === 'record';
    // RC-01: a finished recording brings what was recorded, base64 JSON so the
    // security stack cannot alter a recorded "<" or a dotted key.
    let recording;
    if (isRecord && status === 'passed') {
      const decoded = decodeRecording(body.recordingBase64);
      if (decoded.error) return next(new ErrorResponse(decoded.error, 400));
      // Review #6: the recording belongs to this job's test case and application.
      const { spec } = decoded.recording;
      if (spec.testCase !== current.testCaseId || spec.application !== (current.record && current.record.application)) {
        return next(new ErrorResponse(`The recording must be for ${current.testCaseId} in ${current.record && current.record.application}`, 400));
      }
      recording = decoded.recording;
    }
    const at = now();
    const job = await Job.findOneAndUpdate(
      owned(req),
      {
        status,
        finishedAt: at,
        lastReportAt: at,
        ...(body.error ? { error: { kind: body.error.kind, message: body.error.message } } : {}),
        evidence: (body.evidence || []).map(({ kind, name, contentType, bytes }) => ({ kind, name, contentType, bytes })),
        // RS-01: a stored test's result goes to its run through the outbox. A
        // cancelled one does not: the person stopped it, and a No Run would
        // replace the case's last real verdict. Its steps stay on the job.
        ...(current.testCaseId && !isRecord && status !== 'cancelled' ? { resultState: 'pending' } : {}),
        ...(recording ? { recording } : {})
      },
      { new: true }
    );
    if (!job) return next(notRunning(req.params.jobId));
    if (job.resultState === 'pending' && onFinished) onFinished();
    res.status(200).json({ success: true, data: job });
  });

  // RC-01: the recorder's live step lines (the last 500 kept). Answers whether
  // the user pressed Stop (keep what was recorded) or Discard (cancel).
  const MAX_LINES = 500;
  const recordProgress = asyncHandler(async (req, res, next) => {
    if (!JOB_ID_RE.test(req.params.jobId)) return next(notRunning(req.params.jobId));
    const lines = (req.body || {}).lines === undefined ? [] : req.body.lines;
    if (!Array.isArray(lines) || lines.length > 50 || !lines.every((l) => typeof l === 'string' && l.length <= 500)) {
      return next(new ErrorResponse('lines must be a list of at most 50 texts of at most 500 characters', 400));
    }
    const job = await Job.findOne({ ...owned(req), kind: 'record' });
    if (!job) return next(notRunning(req.params.jobId));
    const kept = [...(job.recordedLines || []), ...lines].slice(-MAX_LINES);
    const updated = await Job.findOneAndUpdate({ ...owned(req), kind: 'record' }, { recordedLines: kept, lastReportAt: now() }, { new: true });
    if (!updated) return next(notRunning(req.params.jobId));
    res.status(200).json({ success: true, data: { stop: Boolean(updated.stopRequested), cancel: Boolean(updated.cancelRequested) } });
  });

  // AM-16: the job's environment secrets, for the runner running it, now.
  // Decrypted from the current settings on every call and written nowhere; a
  // secret deleted since queueing is simply absent. Any other caller gets the
  // same 409 as the step routes, so it learns nothing about the job.
  const secrets = asyncHandler(async (req, res, next) => {
    if (!JOB_ID_RE.test(req.params.jobId)) return next(notRunning(req.params.jobId));
    const job = await Job.findOne(owned(req));
    if (!job) return next(notRunning(req.params.jobId));
    const names = Array.from(job.secretNames || []);
    if (!job.environmentId || names.length === 0) return res.status(200).json({ success: true, data: { secrets: [] } });
    const settings = await EnvironmentSettings.findOne({ projectId: req.runner.projectId, environmentId: job.environmentId });
    if (settings && settings.protected && !job.protectedAtQueue) {
      return next(new ErrorResponse(`${job.environmentName || job.environmentId} was protected after this job was queued; queue it again`, 409));
    }
    const out = [];
    for (const name of names) {
      const stored = settings && Array.from(settings.secrets).find((s) => s.name === name);
      if (!stored) continue;
      try {
        out.push({ name, value: crypto.decryptSecret(stored.value, secretContext(req.runner.projectId, job.environmentId, name)) });
      } catch (err) {
        return next(new ErrorResponse(`The secret ${name} could not be opened`, 500));
      }
    }
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ success: true, data: { secrets: out } });
  });

  return { heartbeat, claim, reportStep, complete, secrets, recordProgress };
}

module.exports = { createAgentControllers };
