// Automated tests, saved as versions per test case (AD-01, AD-11), with
// save-time element warnings (AD-12) and where-used (OR-03). Every query is
// scoped to req.projectScope.projectId; a save takes only spec and
// baseVersion from the body.

const { ErrorResponse, asyncHandler } = require('@srckube/service-core');
const { validateSpec } = require('@srckube/automation-spec');
const { DownstreamError } = require('../lib/clients');

const TC_RE = /^TC-[0-9]+$/;
const VERSION_RE = /^[0-9]+$/;

/** The steps of a spec that name the element, with their 0-based index. */
function stepsUsing(spec, element) {
  const found = [];
  ((spec && spec.steps) || []).forEach((step, index) => {
    const body = step[Object.keys(step)[0]];
    if (body && body.element === element) found.push({ index, step });
  });
  return found;
}

/** The element names a spec's steps use, in first-use order. */
function elementRefs(spec) {
  const names = [];
  for (const step of spec.steps || []) {
    const body = step[Object.keys(step)[0]];
    if (body && typeof body.element === 'string' && !names.includes(body.element)) names.push(body.element);
  }
  return names;
}

const summary = (v) => ({
  testCaseId: v.testCaseId,
  version: v.version,
  testCaseVersion: v.testCaseVersion,
  application: v.application,
  createdBy: v.createdBy,
  createdAt: v.createdAt
});

const caseNumber = (testCaseId) => Number(testCaseId.slice(3));

function createTestControllers({ TestVersion, GroupVersion, clients, auditFn }) {
  const actor = (req) => req.kauth.grant.access_token.content.sub;
  const scoped = (req) => ({ projectId: req.projectScope.projectId });
  const noTest = (id) => new ErrorResponse(`${id} has no automated test`, 404);
  const passOn = (err, next) => {
    if (err instanceof DownstreamError) return next(new ErrorResponse(err.message, err.status));
    return next(err);
  };
  const latestOf = (req, testCaseId) => TestVersion.findOne({ ...scoped(req), testCaseId }).sort({ version: -1 });
  const changed = (testCaseId, now) => new ErrorResponse(`${testCaseId} was changed by someone else (now version ${now}); reload it`, 409);

  const save = asyncHandler(async (req, res, next) => {
    const { testCaseId } = req.params;
    if (!TC_RE.test(testCaseId)) return next(new ErrorResponse(`No test case ${testCaseId} in this project`, 404));
    const { spec, baseVersion } = req.body || {};
    if (!Number.isInteger(baseVersion) || baseVersion < 0) {
      return next(new ErrorResponse('baseVersion must be the version you started from: 0 for a first save', 400));
    }
    const validation = validateSpec(spec);
    if (!validation.valid) {
      return res.status(400).json({ success: false, error: 'The test is not a valid srckube/v1 spec', errors: validation.errors });
    }
    if (spec.testCase !== testCaseId) return next(new ErrorResponse(`The spec is for ${spec.testCase}, not ${testCaseId}`, 400));

    const latest = await latestOf(req, testCaseId);
    const current = latest ? latest.version : 0;
    if (baseVersion !== current) return next(changed(testCaseId, current));

    let testCase;
    try {
      testCase = await clients.getTestCase(req, testCaseId);
    } catch (err) {
      return passOn(err, next);
    }
    if (!testCase) return next(new ErrorResponse(`No test case ${testCaseId} in this project`, 404));

    const refs = elementRefs(spec);
    const warnings = [];
    if (refs.length > 0) {
      try {
        const { missing } = await clients.resolveElements(req, spec.application, refs);
        for (const name of missing) warnings.push(`Element ${name} is not in the object repository for ${spec.application} yet`);
      } catch (err) {
        warnings.push('Elements could not be checked');
      }
    }

    // AD-05: a group with no automated steps yet saves, with a warning.
    if (GroupVersion) {
      const used = [...new Set((spec.steps || []).filter((st) => st && st.useGroup).map((st) => st.useGroup.group))];
      for (const id of used) {
        if (!(await GroupVersion.findOne({ ...scoped(req), sharedStepId: id }))) warnings.push(`Step group ${id} has no automated steps yet`);
      }
    }

    let created;
    try {
      created = await TestVersion.create({
        projectId: req.projectScope.projectId,
        testCaseId,
        version: current + 1,
        testCaseVersion: testCase.version,
        application: spec.application,
        spec,
        elementRefs: refs,
        createdBy: actor(req)
      });
    } catch (err) {
      if (err.code !== 11000) throw err;
      const now = await latestOf(req, testCaseId);
      return next(changed(testCaseId, now ? now.version : current + 1));
    }
    const data = created.toJSON();
    await auditFn(req, { entityType: 'automatedTest', entityId: testCaseId, action: 'create', after: summary(created) });
    res.status(201).json({ success: true, data, warnings });
  });

  const list = asyncHandler(async (req, res) => {
    const all = await TestVersion.find(scoped(req)).select('-spec').sort({ testCaseId: 1, version: -1 });
    const latest = new Map();
    for (const v of all) if (!latest.has(v.testCaseId) || latest.get(v.testCaseId).version < v.version) latest.set(v.testCaseId, v);
    const data = [...latest.values()].sort((a, b) => caseNumber(a.testCaseId) - caseNumber(b.testCaseId)).map(summary);
    res.status(200).json({ success: true, count: data.length, data });
  });

  const usage = asyncHandler(async (req, res, next) => {
    const { application, element } = req.query;
    if (typeof application !== 'string' || application.length === 0) return next(new ErrorResponse('application is required', 400));
    if (typeof element !== 'string' || element.length === 0) return next(new ErrorResponse('element is required', 400));
    // Three queries however many tests use the element (review I2): the
    // candidates, every version number of those, then the latest ones in full.
    const candidates = await TestVersion.find({ ...scoped(req), application, elementRefs: element }).select('testCaseId');
    const ids = [...new Set(candidates.map((v) => v.testCaseId))];
    const data = [];
    if (ids.length > 0) {
      const heads = await TestVersion.find({ ...scoped(req), testCaseId: { $in: ids } }).select('testCaseId version application elementRefs');
      const latest = new Map();
      for (const v of heads) if (!latest.has(v.testCaseId) || latest.get(v.testCaseId).version < v.version) latest.set(v.testCaseId, v);
      const using = [...latest.values()].filter((v) => v.application === application && (v.elementRefs || []).includes(element));
      if (using.length > 0) {
        const wanted = new Map(using.map((v) => [v.testCaseId, v.version]));
        const full = await TestVersion.find({
          ...scoped(req),
          testCaseId: { $in: [...wanted.keys()] },
          version: { $in: [...new Set(wanted.values())] }
        });
        for (const v of full) {
          if (wanted.get(v.testCaseId) === v.version) data.push({ testCaseId: v.testCaseId, version: v.version, steps: stepsUsing(v.spec, element) });
        }
        data.sort((a, b) => caseNumber(a.testCaseId) - caseNumber(b.testCaseId));
      }
    }
    res.status(200).json({ success: true, count: data.length, data });
  });

  // { element, tests } for each element of the application, counting each
  // test case's latest version only, and only when it is for that application.
  const usageCounts = asyncHandler(async (req, res, next) => {
    const { application } = req.query;
    if (typeof application !== 'string' || application.length === 0) return next(new ErrorResponse('application is required', 400));
    const all = await TestVersion.find(scoped(req)).select('testCaseId version application elementRefs');
    const latest = new Map();
    for (const v of all) if (!latest.has(v.testCaseId) || latest.get(v.testCaseId).version < v.version) latest.set(v.testCaseId, v);
    const counts = new Map();
    for (const v of latest.values()) {
      if (v.application !== application) continue;
      for (const name of v.elementRefs || []) counts.set(name, (counts.get(name) || 0) + 1);
    }
    const data = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([element, tests]) => ({ element, tests }));
    res.status(200).json({ success: true, count: data.length, data });
  });

  const getLatest = asyncHandler(async (req, res, next) => {
    const { testCaseId } = req.params;
    if (!TC_RE.test(testCaseId)) return next(noTest(testCaseId));
    const latest = await latestOf(req, testCaseId);
    if (!latest) return next(noTest(testCaseId));
    res.status(200).json({ success: true, data: latest });
  });

  const versions = asyncHandler(async (req, res, next) => {
    const { testCaseId } = req.params;
    if (!TC_RE.test(testCaseId)) return next(noTest(testCaseId));
    const all = await TestVersion.find({ ...scoped(req), testCaseId }).select('-spec').sort({ version: -1 });
    res.status(200).json({ success: true, count: all.length, data: all.map(summary) });
  });

  const getVersion = asyncHandler(async (req, res, next) => {
    const { testCaseId, version } = req.params;
    const missing = () => new ErrorResponse(`${testCaseId} has no version ${version}`, 404);
    if (!TC_RE.test(testCaseId) || !VERSION_RE.test(version)) return next(missing());
    const found = await TestVersion.findOne({ ...scoped(req), testCaseId, version: Number(version) });
    if (!found) return next(missing());
    res.status(200).json({ success: true, data: found });
  });

  return { save, list, usage, usageCounts, getLatest, versions, getVersion };
}

module.exports = { createTestControllers, elementRefs, TC_RE };
