const { validateSpec, findReferences, SPEC_VERSION, STEP_KEYWORDS } = require('..');
const example = require('./fixtures/plan-example.json');

const withSteps = (steps) => ({ spec: SPEC_VERSION, testCase: 'TC-1', application: 'app', steps });
const clone = (o) => JSON.parse(JSON.stringify(o));

describe('validateSpec — step spec v1 (AM-02)', () => {
  test('accepts the plan example', () => {
    expect(validateSpec(example)).toEqual({ valid: true, errors: [] });
  });

  test('exports the version and the v1 keywords; the eight original ones first, unchanged (GR-7)', () => {
    expect(SPEC_VERSION).toBe('srckube/v1');
    expect(STEP_KEYWORDS.slice(0, 8)).toEqual(['open', 'click', 'fill', 'select', 'press', 'expect', 'apiRequest', 'expectValue']);
    expect(STEP_KEYWORDS.slice(8)).toEqual(['expectUrl', 'expectTitle', 'wait', 'capture', 'useGroup']);
  });

  test('rejects missing spec header', () => {
    const spec = clone(example);
    delete spec.spec;
    const { valid, errors } = validateSpec(spec);
    expect(valid).toBe(false);
    expect(errors).toEqual([expect.objectContaining({ path: 'spec' })]);
  });

  test('rejects a wrong spec version', () => {
    const { errors } = validateSpec({ ...clone(example), spec: 'srckube/v2' });
    expect(errors).toEqual([expect.objectContaining({ path: 'spec' })]);
    expect(errors[0].message).toContain('srckube/v1');
  });

  test('rejects a test case id srckube did not mint', () => {
    const { errors } = validateSpec({ ...clone(example), testCase: 'login-test' });
    expect(errors).toEqual([expect.objectContaining({ path: 'testCase' })]);
  });

  test('rejects extra top-level field engine (WE-01: the spec never names an engine)', () => {
    const { errors } = validateSpec({ ...clone(example), engine: 'playwright' });
    expect(errors).toEqual([expect.objectContaining({ path: 'engine' })]);
  });

  test('rejects an empty step list', () => {
    const { errors } = validateSpec(withSteps([]));
    expect(errors).toEqual([expect.objectContaining({ path: 'steps' })]);
  });

  test('unknown keyword gives exactly one error naming it', () => {
    const { errors } = validateSpec(withSteps([{ clik: { element: 'Login.SignIn' } }]));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('steps[0]');
    expect(errors[0].message).toContain('clik');
  });

  test('a step with two keywords is one error', () => {
    const { errors } = validateSpec(withSteps([{ click: { element: 'A.B' }, open: { url: 'http://x' } }]));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('steps[0]');
  });

  test('rejects raw selector as element (AD-03)', () => {
    const { errors } = validateSpec(withSteps([{ fill: { element: '#email', value: 'x' } }]));
    expect(errors).toEqual([expect.objectContaining({ path: 'steps[0].fill.element' })]);
  });

  test('reports a missing required field at its own path', () => {
    const { errors } = validateSpec(withSteps([{ fill: { element: 'Login.Email' } }]));
    expect(errors).toEqual([expect.objectContaining({ path: 'steps[0].fill.value' })]);
  });

  test('reports an unknown parameter at its own path', () => {
    const { errors } = validateSpec(withSteps([{ click: { element: 'A.B', force: true } }]));
    expect(errors).toEqual([expect.objectContaining({ path: 'steps[0].click.force' })]);
  });

  test('expect needs exactly one of visible/contains', () => {
    const both = validateSpec(withSteps([{ expect: { element: 'A.B', visible: true, contains: 'x' } }]));
    expect(both.errors).toHaveLength(1);
    expect(both.errors[0].path).toBe('steps[0].expect');
    expect(both.errors[0].message).toMatch(/visible.*contains/);
    const neither = validateSpec(withSteps([{ expect: { element: 'A.B' } }]));
    expect(neither.errors).toHaveLength(1);
    expect(neither.errors[0].path).toBe('steps[0].expect');
  });

  test('expectValue needs exactly one comparison', () => {
    const { errors } = validateSpec(withSteps([{ expectValue: { of: '${vars.n}', equals: 1, lessThan: 2 } }]));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('steps[0].expectValue');
  });

  test('apiRequest save must be JSONPath', () => {
    const { errors } = validateSpec(withSteps([{ apiRequest: { method: 'GET', url: 'http://x', save: { n: 'total' } } }]));
    expect(errors).toEqual([expect.objectContaining({ path: 'steps[0].apiRequest.save.n' })]);
  });

  test('select needs element and option', () => {
    const { errors } = validateSpec(withSteps([{ select: { element: 'A.B' } }]));
    expect(errors).toEqual([expect.objectContaining({ path: 'steps[0].select.option', message: 'is required' })]);
  });

  test('press takes only Enter, Tab or Escape', () => {
    const { errors } = validateSpec(withSteps([{ press: { element: 'A.B', key: 'Space' } }]));
    expect(errors).toEqual([expect.objectContaining({ path: 'steps[0].press.key' })]);
    expect(validateSpec(withSteps([{ press: { element: 'A.B', key: 'Enter' } }])).valid).toBe(true);
  });

  test('select option may use a reference', () => {
    expect(validateSpec(withSteps([{ select: { element: 'A.B', option: '${data.plan}' } }])).valid).toBe(true);
  });

  // The dotted names were renamed because a dotted key cannot be stored:
  // the security middleware deletes it and Mongo refuses it. No aliases.
  test('the old dotted keywords are not accepted', () => {
    for (const step of [
      { 'api.request': { method: 'GET', url: 'http://x' } },
      { 'expect.value': { of: '${vars.n}', equals: 1 } }
    ]) {
      expect(validateSpec(withSteps([step])).valid).toBe(false);
    }
  });

  test('bad reference namespace is a field-level error', () => {
    const { errors } = validateSpec(withSteps([{ open: { url: '${envs.baseUrl}/login' } }]));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('steps[0].open.url');
    expect(errors[0].message).toContain('envs');
  });

  test('unclosed reference is a field-level error', () => {
    const { errors } = validateSpec(withSteps([{ open: { url: '${env.baseUrl/login' } }]));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('steps[0].open.url');
    expect(errors[0].message).toContain('unclosed');
  });

  test('literal $${ is allowed and is not a reference', () => {
    expect(validateSpec(withSteps([{ fill: { element: 'A.B', value: 'cost $${notARef}' } }])).valid).toBe(true);
  });

  test('rejects a non-object', () => {
    expect(validateSpec(null).valid).toBe(false);
    expect(validateSpec('spec').valid).toBe(false);
  });
});

describe('findReferences', () => {
  test('lists every reference with namespace and name', () => {
    expect(findReferences('${env.baseUrl}/x?u=${data.user.name}')).toEqual([
      { namespace: 'env', name: 'baseUrl', raw: '${env.baseUrl}' },
      { namespace: 'data', name: 'user.name', raw: '${data.user.name}' }
    ]);
  });

  test('skips the literal escape', () => {
    expect(findReferences('$${env.x}')).toEqual([]);
  });
});
