'use strict';

// Field-level validation for the step spec. Returns errors a person can act
// on: { path: 'steps[2].fill.element', message: 'must be an element name …' }.
//
// Ajv does the structural work; this module turns its errors into one error
// per problem. Two rewrites matter:
//   - A step whose keyword is unknown, or which has several keywords, gets ONE
//     error at steps[N]; everything Ajv said beneath it is dropped.
//   - An "exactly one of" (oneOf of required branches) gets ONE error naming
//     the choices, instead of one "missing property" per branch.

const Ajv2020 = require('ajv/dist/2020');
const { schema, groupSchema, SPEC_VERSION, STEP_KEYWORDS } = require('./schema');
const { scanReferences } = require('./references');

// strictRequired off: the "exactly one of" branches name properties declared one
// level up, which is valid JSON Schema but trips that one strict check.
const ajv = new Ajv2020({ allErrors: true, verbose: true, strict: true, strictRequired: false });
const ajvValidate = ajv.compile(schema);
const ajvValidateGroup = ajv.compile(groupSchema);

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function decodePointer(pointer) {
  if (!pointer) return [];
  return pointer
    .split('/')
    .slice(1)
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function formatPath(segments) {
  let out = '';
  for (const seg of segments) {
    if (typeof seg === 'number' || /^[0-9]+$/.test(seg)) out += `[${seg}]`;
    else if (IDENT_RE.test(seg)) out += out ? `.${seg}` : seg;
    else out += `['${seg.replace(/'/g, "\\'")}']`;
  }
  return out;
}

function describe(err) {
  switch (err.keyword) {
    case 'const':
      return err.instancePath === '/spec'
        ? `must be "${SPEC_VERSION}"`
        : `must be ${JSON.stringify(err.params.allowedValue)}`;
    case 'pattern':
      if (err.instancePath === '/testCase') return 'must be a srckube test case id such as TC-12';
      if (/\/element$/.test(err.instancePath)) {
        return 'must be an element name such as Login.SignIn, not a selector';
      }
      if (err.parentSchema && err.parentSchema.pattern === '^\\$') return 'must be a JSONPath starting with $';
      if (/\/group$/.test(err.instancePath)) return 'must be a shared step id such as SS-12';
      return `must match ${err.params.pattern}`;
    case 'enum':
      return `must be one of ${err.params.allowedValues.join(', ')}`;
    case 'type':
      return `must be ${err.params.type}`;
    case 'minLength':
      return 'must not be empty';
    case 'minItems':
      return `must have at least ${err.params.limit} item${err.params.limit === 1 ? '' : 's'}`;
    default:
      return err.message;
  }
}

function errorPath(err) {
  const segs = decodePointer(err.instancePath);
  if (err.keyword === 'required' || err.keyword === 'dependentRequired') segs.push(err.params.missingProperty);
  if (err.keyword === 'additionalProperties') segs.push(err.params.additionalProperty);
  return segs;
}

function stepShapeErrors(spec) {
  const out = new Map(); // step index -> error
  if (!spec || !Array.isArray(spec.steps)) return out;
  spec.steps.forEach((step, i) => {
    const path = formatPath(['steps', i]);
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
      out.set(i, { path, message: 'must be a step such as { click: { element: Login.SignIn } }' });
      return;
    }
    const keys = Object.keys(step);
    if (keys.length !== 1) {
      out.set(i, {
        path,
        message: keys.length === 0 ? 'is empty; it needs one keyword' : `has ${keys.length} keywords (${keys.join(', ')}); a step has exactly one`
      });
      return;
    }
    if (!STEP_KEYWORDS.includes(keys[0])) {
      out.set(i, { path, message: `uses unknown keyword "${keys[0]}"; use one of ${STEP_KEYWORDS.join(', ')}` });
    }
  });
  return out;
}

function schemaErrors(spec, check = ajvValidate) {
  if (check(spec)) return [];
  const raw = check.errors;
  const badSteps = stepShapeErrors(spec);

  // schemaPaths of failing oneOf nodes: their branch errors are noise.
  const oneOfPaths = raw.filter((e) => e.keyword === 'oneOf').map((e) => e.schemaPath.replace(/\/oneOf$/, '/oneOf/'));

  const errors = [...badSteps.values()];
  const seen = new Set(errors.map((e) => e.path));
  for (const err of raw) {
    const segs = errorPath(err);
    if (segs[0] === 'steps' && segs.length >= 2 && badSteps.has(Number(segs[1]))) continue;
    if (err.keyword === 'propertyNames' || err.keyword === 'minProperties' || err.keyword === 'maxProperties') continue;
    if (oneOfPaths.some((p) => err.schemaPath.startsWith(p))) continue;

    let message;
    if (err.keyword === 'oneOf') {
      const choices = err.schema.map((b) => b.required[0]);
      message = `needs exactly one of: ${choices.join(', ')}`;
    } else if (err.keyword === 'required') {
      message = 'is required';
    } else if (err.keyword === 'dependentRequired') {
      message = `is required with ${err.params.property}`;
    } else if (err.keyword === 'additionalProperties') {
      message = err.instancePath === '' && err.params.additionalProperty === 'engine'
        ? 'is not allowed; the engine is set on the application, not in the spec'
        : 'is not allowed';
    } else {
      message = describe(err);
    }
    const path = formatPath(segs);
    const key = `${path}\u0000${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    errors.push({ path, message });
  }
  return errors;
}

// params: null in a test (no ${params.x} allowed), a list of names in a group.
function referenceErrors(spec, params = null) {
  const errors = [];
  const walk = (node, segs) => {
    if (typeof node === 'string') {
      const { refs, problems } = scanReferences(node);
      for (const problem of problems) errors.push({ path: formatPath(segs), message: problem });
      for (const ref of refs) {
        if (ref.namespace !== 'params') continue;
        if (params === null) errors.push({ path: formatPath(segs), message: `uses ${ref.raw}, which works only inside a step group` });
        else if (!params.includes(ref.name)) errors.push({ path: formatPath(segs), message: `uses ${ref.raw}, but params.${ref.name} is not a parameter of this group` });
      }
    } else if (Array.isArray(node)) {
      node.forEach((v, i) => walk(v, [...segs, i]));
    } else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) walk(v, [...segs, k]);
    }
  };
  if (spec && Array.isArray(spec.steps)) walk(spec.steps, ['steps']);
  return errors;
}

// AD-05: a useGroup may pass each parameter once.
function useGroupErrors(spec) {
  const errors = [];
  if (!spec || !Array.isArray(spec.steps)) return errors;
  spec.steps.forEach((step, i) => {
    const w = step && step.useGroup && Array.isArray(step.useGroup.with) ? step.useGroup.with : [];
    const names = w.map((x) => x && x.name);
    const twice = names.find((n, j) => names.indexOf(n) !== j);
    if (twice) errors.push({ path: formatPath(['steps', i, 'useGroup', 'with']), message: `passes the parameter ${twice} twice` });
  });
  return errors;
}

function validateSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { valid: false, errors: [{ path: '', message: 'must be an object with spec, testCase, application and steps' }] };
  }
  const errors = [...schemaErrors(spec), ...referenceErrors(spec), ...useGroupErrors(spec)];
  return { valid: errors.length === 0, errors };
}

/** AD-05: a step group document { spec, group, application, params, steps }. */
function validateGroup(group) {
  if (!group || typeof group !== 'object' || Array.isArray(group)) {
    return { valid: false, errors: [{ path: '', message: 'must be an object with spec, group, application, params and steps' }] };
  }
  const params = Array.isArray(group.params) ? group.params.filter((p) => typeof p === 'string') : [];
  const errors = [...schemaErrors(group, ajvValidateGroup), ...referenceErrors(group, params), ...useGroupErrors(group)];
  return { valid: errors.length === 0, errors };
}

module.exports = { validateSpec, validateGroup, formatPath };
