// The agent protocol (EX-05, EX-07). Every query is scoped to the runner's
// own project, taken from its registration (req.runner), never from a header
// or body. A runner may write only to a job it claimed and that is still
// running; anything else is 409, so a runner of another project cannot even
// learn whether a job id exists.

const { ErrorResponse, asyncHandler } = require('@srckube/service-core');
const { expireStale } = require('../lib/stale');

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

function createAgentControllers({ Job, pollMs = 250, maxWaitMs = 25000, now = () => new Date() }) {
  const notRunning = (jobId) => new ErrorResponse(`${jobId} is not running on this runner`, 409);
  const owned = (req) => ({ projectId: req.runner.projectId, jobId: req.params.jobId, runnerId: req.runner.runnerId, status: 'running' });

  const heartbeat = asyncHandler(async (req, res) => {
    const { runnerId, projectId, capabilities } = req.runner;
    res.status(200).json({ success: true, data: { runnerId, projectId, capabilities: [...capabilities] } });
  });

  async function tryClaim(runner) {
    const have = new Set(runner.capabilities);
    const candidates = await Job.find({ projectId: runner.projectId, status: 'queued' }).sort({ queuedAt: 1, id: 1 }).limit(20);
    for (const job of candidates) {
      if (!job.requiredCapabilities.every((c) => have.has(c))) continue;
      const at = now();
      // Compare-and-set on status: of two runners racing for one job, one wins.
      const claimed = await Job.findOneAndUpdate(
        { _id: job._id, status: 'queued' },
        { status: 'running', runnerId: runner.runnerId, startedAt: at, lastReportAt: at },
        { new: true }
      );
      if (claimed) return claimed;
    }
    return null;
  }

  // Long-poll: answer as soon as there is work, or 204 once waitMs runs out.
  const claim = asyncHandler(async (req, res) => {
    const requested = Number((req.body || {}).waitMs);
    const waitMs = Number.isFinite(requested) ? Math.min(Math.max(requested, 0), maxWaitMs) : 0;
    const deadline = Date.now() + waitMs;
    await expireStale(Job, { projectId: req.runner.projectId }, now());
    for (;;) {
      const job = await tryClaim(req.runner);
      if (job) {
        const { jobId, spec, elements, env, data, browser } = job.toJSON();
        return res.status(200).json({
          success: true,
          data: { jobId, spec, elements: toMap(elements, 'locators'), env: toMap(env, 'value'), data: toMap(data, 'value'), browser }
        });
      }
      const left = deadline - Date.now();
      if (left <= 0 || req.aborted) return res.status(204).end();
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
    const at = now();
    const job = await Job.findOneAndUpdate(
      owned(req),
      {
        status,
        finishedAt: at,
        lastReportAt: at,
        ...(body.error ? { error: { kind: body.error.kind, message: body.error.message } } : {}),
        evidence: (body.evidence || []).map(({ kind, name, contentType, bytes }) => ({ kind, name, contentType, bytes }))
      },
      { new: true }
    );
    if (!job) return next(notRunning(req.params.jobId));
    res.status(200).json({ success: true, data: job });
  });

  return { heartbeat, claim, reportStep, complete };
}

module.exports = { createAgentControllers };
