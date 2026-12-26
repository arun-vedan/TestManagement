// AD-04 – AD-07 (Phase 1 editor depth): the additive keywords, the params
// namespace, step groups and their expansion. Every v1 spec stored before
// stays valid (GR-7): the plan example and fixtures still pass in validate.test.js.
const { validateSpec, validateGroup, collectGroups, expandGroups } = require('..');

const withSteps = (steps) => ({ spec: 'srckube/v1', testCase: 'TC-1', application: 'app', steps });
const ok = (steps) => expect(validateSpec(withSteps(steps))).toEqual({ valid: true, errors: [] });
const bad = (steps, path, message) => {
  const { valid, errors } = validateSpec(withSteps(steps));
  expect(valid).toBe(false);
  expect(errors).toEqual(expect.arrayContaining([expect.objectContaining({ path, ...(message ? { message: expect.stringMatching(message) } : {}) })]));
};

describe('AD-06 assertions', () => {
  test('expect checks a value, an attribute or a count, exactly one at a time', () => {
    ok([{ expect: { element: 'Cart.Qty', value: '2' } }]);
    ok([{ expect: { element: 'Cart.Qty', value: '' } }]);
    ok([{ expect: { element: 'Cart.Go', attribute: { name: 'aria-disabled', equals: 'true' } } }]);
    ok([{ expect: { element: 'Cart.Row', count: 0 } }]);
    bad([{ expect: { element: 'Cart.Row', count: 3, visible: true } }], 'steps[0].expect', /exactly one of: visible, contains, value, attribute, count/);
    bad([{ expect: { element: 'Cart.Row', count: -1 } }], 'steps[0].expect.count');
    bad([{ expect: { element: 'Cart.Row', count: 1.5 } }], 'steps[0].expect.count');
    bad([{ expect: { element: 'Cart.Go', attribute: { name: '' , equals: 'x' } } }], 'steps[0].expect.attribute.name');
    bad([{ expect: { element: 'Cart.Go', attribute: { name: 'class' } } }], 'steps[0].expect.attribute.equals');
  });

  test('expectUrl and expectTitle check equals or contains', () => {
    ok([{ expectUrl: { contains: '/cart' } }, { expectTitle: { equals: 'Cart' } }]);
    bad([{ expectUrl: {} }], 'steps[0].expectUrl', /exactly one of: equals, contains/);
    bad([{ expectTitle: { equals: 'a', contains: 'b' } }], 'steps[0].expectTitle');
  });
});

describe('AD-07 waits', () => {
  test('wait for an element state, with an optional timeout, or for some seconds', () => {
    ok([{ wait: { element: 'Cart.Spinner', until: 'hidden' } }, { wait: { element: 'Cart.Go', until: 'enabled', timeoutSeconds: 30 } }, { wait: { seconds: 1.5 } }]);
    bad([{ wait: { element: 'Cart.Go' } }], 'steps[0].wait.until');
    bad([{ wait: { element: 'Cart.Go', until: 'clickable' } }], 'steps[0].wait.until');
    bad([{ wait: { seconds: 61 } }], 'steps[0].wait.seconds');
    bad([{ wait: { seconds: 2, element: 'Cart.Go', until: 'visible' } }], 'steps[0].wait', /exactly one of: element, seconds/);
    bad([{ wait: { seconds: 2, timeoutSeconds: 5 } }], 'steps[0].wait.element', /with timeoutSeconds/);
    bad([{ wait: { element: 'Cart.Go', until: 'visible', timeoutSeconds: 301 } }], 'steps[0].wait.timeoutSeconds');
  });
});

describe('AD-04 capture', () => {
  test('captures text or an attribute into a variable name', () => {
    ok([{ capture: { element: 'Order.Number', as: 'orderNo' } }, { capture: { element: 'Order.Link', as: 'href1', attribute: 'href' } }, { fill: { element: 'Search.Box', value: '${vars.orderNo}' } }]);
    bad([{ capture: { element: 'Order.Number', as: 'order-no' } }], 'steps[0].capture.as');
    bad([{ capture: { element: 'Order.Number' } }], 'steps[0].capture.as');
  });
});

describe('AD-05 useGroup and params', () => {
  test('useGroup names a shared step and passes parameters as a list', () => {
    ok([{ useGroup: { group: 'SS-12' } }, { useGroup: { group: 'SS-3', with: [{ name: 'user', value: '${data.email}' }] } }]);
    bad([{ useGroup: { group: 'TC-12' } }], 'steps[0].useGroup.group');
    bad([{ useGroup: { group: 'SS-1', with: { user: 'x' } } }], 'steps[0].useGroup.with');
    bad([{ useGroup: { group: 'SS-1', with: [{ name: 'user', value: 'a' }, { name: 'user', value: 'b' }] } }], 'steps[0].useGroup.with', /twice/);
  });

  test('${params.x} belongs only in a group', () => {
    bad([{ fill: { element: 'Login.Email', value: '${params.user}' } }], 'steps[0].fill.value', /only inside a step group/);
  });

  test('validateGroup checks a group document and its declared parameters', () => {
    const group = { spec: 'srckube/v1', group: 'SS-12', application: 'shop', params: ['user'], steps: [{ fill: { element: 'Login.Email', value: '${params.user}' } }] };
    expect(validateGroup(group)).toEqual({ valid: true, errors: [] });
    expect(validateGroup({ ...group, params: [] }).errors).toEqual([expect.objectContaining({ path: 'steps[0].fill.value', message: expect.stringMatching(/params.user is not a parameter of this group/) })]);
    expect(validateGroup({ ...group, group: 'X' }).valid).toBe(false);
    expect(validateGroup({ ...group, testCase: 'TC-1' }).valid).toBe(false);
    expect(validateGroup({ ...group, params: ['user', 'user'] }).valid).toBe(false);
    expect(validateGroup({ ...group, params: ['bad-name'] }).valid).toBe(false);
  });
});

describe('expanding groups', () => {
  const login = { group: 'SS-1', application: 'app', params: ['user'], steps: [{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: '${params.user}' } }, { useGroup: { group: 'SS-2' } }] };
  const submit = { group: 'SS-2', application: 'app', params: [], steps: [{ click: { element: 'Login.SignIn' } }] };
  const caseSpec = withSteps([{ useGroup: { group: 'SS-1', with: [{ name: 'user', value: '${data.email}' }] } }, { expect: { element: 'Home.Banner', visible: true } }]);

  test('collectGroups names the groups a spec uses directly', () => {
    expect(collectGroups(caseSpec)).toEqual(['SS-1']);
    expect(collectGroups(login)).toEqual(['SS-2']);
  });

  test('replaces each useGroup by its steps, filling ${params.x}, nested groups included', () => {
    const out = expandGroups(caseSpec, new Map([['SS-1', login], ['SS-2', submit]]));
    expect(out.errors).toEqual([]);
    expect(out.spec.steps).toEqual([{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: '${data.email}' } }, { click: { element: 'Login.SignIn' } }, { expect: { element: 'Home.Banner', visible: true } }]);
    expect(validateSpec(out.spec).valid).toBe(true);
  });

  test('an unknown group, a missing parameter, another application, a cycle and too deep a nesting are errors', () => {
    expect(expandGroups(caseSpec, new Map([['SS-2', submit]])).errors[0]).toMatch(/SS-1 has no automated steps/);
    expect(expandGroups(withSteps([{ useGroup: { group: 'SS-1' } }]), new Map([['SS-1', login], ['SS-2', submit]])).errors[0]).toMatch(/needs the parameter user/);
    expect(expandGroups(withSteps([{ useGroup: { group: 'SS-2' } }]), new Map([['SS-2', { ...submit, application: 'crm' }]])).errors[0]).toMatch(/crm/);
    const loop = { ...submit, steps: [{ useGroup: { group: 'SS-2' } }] };
    expect(expandGroups(withSteps([{ useGroup: { group: 'SS-2' } }]), new Map([['SS-2', loop]])).errors[0]).toMatch(/uses itself/);
    const g = (n, next) => [`SS-${n}`, { group: `SS-${n}`, application: 'app', params: [], steps: next ? [{ useGroup: { group: `SS-${next}` } }] : [{ click: { element: 'A.B' } }] }];
    const deep = new Map([g(1, 2), g(2, 3), g(3, 4), g(4)]);
    expect(expandGroups(withSteps([{ useGroup: { group: 'SS-1' } }]), deep).errors[0]).toMatch(/deeper than 3/);
  });

  test('an expansion past 1000 steps is refused (review minor)', () => {
    const wide = (n, next) => [`SS-${n}`, { group: `SS-${n}`, application: 'app', params: [], steps: Array.from({ length: 200 }, () => (next ? { useGroup: { group: `SS-${next}` } } : { click: { element: 'A.B' } })) }];
    const out = expandGroups(withSteps([{ useGroup: { group: 'SS-1' } }]), new Map([wide(1, 2), wide(2)]));
    expect(out.errors[0]).toMatch(/more than 1000 steps/);
  });
});

