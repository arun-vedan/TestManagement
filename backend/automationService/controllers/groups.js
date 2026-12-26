// Step groups (AD-05): the automation of a shared step, saved as versions,
// read by the editor and by the orchestrator when it expands { useGroup }.
// Every query is scoped to req.projectScope.projectId; a save takes only
// group and baseVersion from the body.

const { ErrorResponse, asyncHandler } = require('@srckube/service-core');
const { validateGroup } = require('@srckube/automation-spec');
const { DownstreamError } = require('../lib/clients');

const SS_RE = /^SS-[0-9]+$/;
const VERSION_RE = /^[0-9]+$/;
const ssNumber = (id) => Number(id.slice(3));

function elementRefs(doc) {
  const names = [];
  for (const step of doc.steps || []) {
    const body = step[Object.keys(step)[0]];
    if (body && typeof body.element === 'string' && !names.includes(body.element)) names.push(body.element);
  }
  return names;
}

const summary = (v) => ({
  sharedStepId: v.sharedStepId,
  version: v.version,
  title: v.title,
  application: v.application,
  params: v.params,
  createdBy: v.createdBy,
  createdAt: v.createdAt
});

function createGroupControllers({ GroupVersion, clients, auditFn }) {
  const actor = (req) => req.kauth.grant.access_token.content.sub;
  const scoped = (req) => ({ projectId: req.projectScope.projectId });
  const noGroup = (id) => new ErrorResponse(`${id} has no automated steps`, 404);
  const latestOf = (req, sharedStepId) => GroupVersion.findOne({ ...scoped(req), sharedStepId }).sort({ version: -1 });
  const changed = (id, now) => new ErrorResponse(`${id} was changed by someone else (now version ${now}); reload it`, 409);

  const save = asyncHandler(async (req, res, next) => {
    const { sharedStepId } = req.params;
    if (!SS_RE.test(sharedStepId)) return next(new ErrorResponse(`No shared step ${sharedStepId} in this project`, 404));
    const { group, baseVersion } = req.body || {};
    if (!Number.isInteger(baseVersion) || baseVersion < 0) return next(new ErrorResponse('baseVersion must be the version you started from: 0 for a first save', 400));
    const validation = validateGroup(group);
    if (!validation.valid) return res.status(400).json({ success: false, error: 'The group is not a valid srckube/v1 step group', errors: validation.errors });
    if (group.group !== sharedStepId) return next(new ErrorResponse(`The group is for ${group.group}, not ${sharedStepId}`, 400));
    if ((group.steps || []).some((st) => st && st.useGroup && st.useGroup.group === sharedStepId)) {
      return next(new ErrorResponse(`${sharedStepId} cannot use itself`, 400));
    }

    const latest = await latestOf(req, sharedStepId);
    const current = latest ? latest.version : 0;
    if (baseVersion !== current) return next(changed(sharedStepId, current));

    let shared;
    try {
      shared = await clients.getSharedStep(req, sharedStepId);
    } catch (err) {
      if (err instanceof DownstreamError) return next(new ErrorResponse(err.message, err.status));
      throw err;
    }
    if (!shared) return next(new ErrorResponse(`No shared step ${sharedStepId} in this project`, 404));

    const refs = elementRefs(group);
    const warnings = [];
    if (refs.length > 0) {
      try {
        const { missing } = await clients.resolveElements(req, group.application, refs);
        for (const name of missing) warnings.push(`Element ${name} is not in the object repository for ${group.application} yet`);
      } catch (err) {
        warnings.push('Elements could not be checked');
      }
    }
    let created;
    try {
      created = await GroupVersion.create({
        projectId: req.projectScope.projectId,
        sharedStepId,
        version: current + 1,
        title: shared.title,
        application: group.application,
        params: group.params,
        group,
        elementRefs: refs,
        createdBy: actor(req)
      });
    } catch (err) {
      if (err.code !== 11000) throw err;
      const now = await latestOf(req, sharedStepId);
      return next(changed(sharedStepId, now ? now.version : current + 1));
    }
    await auditFn(req, { entityType: 'stepGroup', entityId: sharedStepId, action: 'create', after: summary(created) });
    res.status(201).json({ success: true, data: created.toJSON(), warnings });
  });

  const list = asyncHandler(async (req, res) => {
    const all = await GroupVersion.find(scoped(req)).select('-group');
    const latest = new Map();
    for (const v of all) if (!latest.has(v.sharedStepId) || latest.get(v.sharedStepId).version < v.version) latest.set(v.sharedStepId, v);
    const data = [...latest.values()].sort((a, b) => ssNumber(a.sharedStepId) - ssNumber(b.sharedStepId)).map(summary);
    res.status(200).json({ success: true, count: data.length, data });
  });

  const getLatest = asyncHandler(async (req, res, next) => {
    const { sharedStepId } = req.params;
    if (!SS_RE.test(sharedStepId)) return next(noGroup(sharedStepId));
    const latest = await latestOf(req, sharedStepId);
    if (!latest) return next(noGroup(sharedStepId));
    // Review I3: a group whose shared step was deleted stops reading, so tests
    // that use it fail at queue time with a clear reason instead of running it.
    let shared;
    try {
      shared = await clients.getSharedStep(req, sharedStepId);
    } catch (err) {
      if (err instanceof DownstreamError) return next(new ErrorResponse(err.message, err.status));
      throw err;
    }
    if (!shared) return next(new ErrorResponse(`Shared step ${sharedStepId} was deleted, so its automated steps can no longer be used`, 404));
    res.status(200).json({ success: true, data: latest });
  });

  const versions = asyncHandler(async (req, res, next) => {
    const { sharedStepId } = req.params;
    if (!SS_RE.test(sharedStepId)) return next(noGroup(sharedStepId));
    const all = await GroupVersion.find({ ...scoped(req), sharedStepId }).select('-group').sort({ version: -1 });
    res.status(200).json({ success: true, count: all.length, data: all.map(summary) });
  });

  const getVersion = asyncHandler(async (req, res, next) => {
    const { sharedStepId, version } = req.params;
    const missing = () => new ErrorResponse(`${sharedStepId} has no version ${version}`, 404);
    if (!SS_RE.test(sharedStepId) || !VERSION_RE.test(version)) return next(missing());
    const found = await GroupVersion.findOne({ ...scoped(req), sharedStepId, version: Number(version) });
    if (!found) return next(missing());
    res.status(200).json({ success: true, data: found });
  });

  return { save, list, getLatest, versions, getVersion };
}

module.exports = { createGroupControllers };
