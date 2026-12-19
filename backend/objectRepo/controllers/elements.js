// Elements of the object repository (OR-01, OR-02). Every query is scoped to
// req.projectScope.projectId; create takes only application, page, name and
// locators from the body, and update only locators.

const { ErrorResponse, asyncHandler } = require('@srckube/service-core');
const Element = require('../models/element');

const ELEMENT_ID_RE = /^EL-[0-9]+$/;
const MAX_RESOLVE = 500;

/** Returns an error message, or null when the locators are acceptable. */
function checkLocators(locators) {
  if (!Array.isArray(locators) || locators.length < 1 || locators.length > Element.MAX_LOCATORS) {
    return `locators must be a list of 1 to ${Element.MAX_LOCATORS} entries, most preferred first`;
  }
  for (const [i, l] of locators.entries()) {
    if (l === null || typeof l !== 'object') return `locators[${i}] must be { strategy, value }`;
    if (!Element.STRATEGIES.includes(l.strategy)) return `locators[${i}].strategy must be one of ${Element.STRATEGIES.join(', ')}`;
    if (typeof l.value !== 'string' || l.value.length === 0) return `locators[${i}].value must be non-empty text`;
    if (l.name !== undefined && typeof l.name !== 'string') return `locators[${i}].name must be text`;
  }
  return null;
}

/** Returns an error message, or null. */
function checkElement({ application, page, name, locators }) {
  if (typeof application !== 'string' || application.length < 1 || application.length > 100) {
    return 'application must be text of 1 to 100 characters';
  }
  if (typeof page !== 'string' || !Element.NAME.test(page)) return 'page must start with a letter and hold only letters, digits and _';
  if (typeof name !== 'string' || !Element.NAME.test(name)) return 'name must start with a letter and hold only letters, digits and _';
  return checkLocators(locators);
}

const cleanLocators = (locators) =>
  locators.map(({ strategy, value, name }) => ({ strategy, value, ...(name !== undefined ? { name } : {}) }));

const plainLocators = (doc) => doc.toObject().locators;

function createElementControllers({ Element: Model, nextSequence, auditFn }) {
  const notFound = () => new ErrorResponse('Element not found', 404);
  const actor = (req) => req.kauth.grant.access_token.content.sub;
  const scoped = (req) => ({ projectId: req.projectScope.projectId });

  const findOwn = async (req) => {
    if (!ELEMENT_ID_RE.test(req.params.elementId)) return null;
    return Model.findOne({ ...scoped(req), elementId: req.params.elementId });
  };

  const create = asyncHandler(async (req, res, next) => {
    const body = req.body || {};
    const problem = checkElement(body);
    if (problem) return next(new ErrorResponse(problem, 400));
    const { application, page, name } = body;
    const taken = await Model.findOne({ ...scoped(req), application, page, name });
    const duplicate = () => new ErrorResponse(`Element ${page}.${name} already exists in ${application}`, 409);
    if (taken) return next(duplicate());
    const id = await nextSequence();
    const sub = actor(req);
    let created;
    try {
      created = await Model.create({
        id,
        elementId: `EL-${id}`,
        projectId: req.projectScope.projectId,
        application,
        page,
        name,
        locators: cleanLocators(body.locators),
        createdBy: sub,
        updatedBy: sub
      });
    } catch (err) {
      if (err.code === 11000) return next(duplicate());
      throw err;
    }
    const data = created.toJSON();
    await auditFn(req, { entityType: 'element', entityId: created.elementId, action: 'create', after: data });
    res.status(201).json({ success: true, data });
  });

  const list = asyncHandler(async (req, res) => {
    const filter = scoped(req);
    if (typeof req.query.application === 'string') filter.application = req.query.application;
    if (typeof req.query.page === 'string') filter.page = req.query.page;
    const elements = await Model.find(filter).sort({ application: 1, page: 1, name: 1 });
    res.status(200).json({ success: true, count: elements.length, data: elements });
  });

  const getOne = asyncHandler(async (req, res, next) => {
    const element = await findOwn(req);
    if (!element) return next(notFound());
    res.status(200).json({ success: true, data: element });
  });

  const update = asyncHandler(async (req, res, next) => {
    const element = await findOwn(req);
    if (!element) return next(notFound());
    const problem = checkLocators((req.body || {}).locators);
    if (problem) return next(new ErrorResponse(problem, 400));
    const before = plainLocators(element);
    const updated = await Model.findOneAndUpdate(
      { ...scoped(req), elementId: element.elementId },
      { locators: cleanLocators(req.body.locators), updatedBy: actor(req) },
      { new: true, runValidators: true }
    );
    if (!updated) return next(notFound());
    await auditFn(req, { entityType: 'element', entityId: updated.elementId, action: 'update', before: { locators: before }, after: { locators: plainLocators(updated) } });
    res.status(200).json({ success: true, data: updated });
  });

  const remove = asyncHandler(async (req, res, next) => {
    const element = await findOwn(req);
    if (!element) return next(notFound());
    await Model.deleteOne({ ...scoped(req), elementId: element.elementId });
    await auditFn(req, { entityType: 'element', entityId: element.elementId, action: 'delete', before: element.toJSON() });
    res.status(200).json({ success: true, data: {} });
  });

  // { application, names: ["Page.Name", ...] } → the locators of those found,
  // and the names not found. Used by automationService (save-time warnings)
  // and orchestratorService (queueing a stored test).
  const resolve = asyncHandler(async (req, res, next) => {
    const { application, names } = req.body || {};
    if (typeof application !== 'string' || application.length === 0) return next(new ErrorResponse('application is required', 400));
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) return next(new ErrorResponse('names must be a list of element names', 400));
    if (names.length > MAX_RESOLVE) return next(new ErrorResponse(`At most ${MAX_RESOLVE} names can be resolved at once`, 400));
    const all = await Model.find({ ...scoped(req), application });
    const byName = new Map(all.map((e) => [`${e.page}.${e.name}`, e]));
    const elements = [];
    const missing = [];
    for (const n of [...new Set(names)]) {
      const e = byName.get(n);
      if (e) elements.push({ name: n, locators: plainLocators(e) });
      else missing.push(n);
    }
    res.status(200).json({ success: true, data: { elements, missing } });
  });

  return { create, list, getOne, update, remove, resolve };
}

module.exports = { createElementControllers, checkElement, checkLocators, ELEMENT_ID_RE };
