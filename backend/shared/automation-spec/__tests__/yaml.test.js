const fs = require('fs');
const path = require('path');
const { parseSpecYaml, stringifySpecYaml } = require('..');
const example = require('./fixtures/plan-example.json');

const canonical = fs.readFileSync(path.join(__dirname, 'fixtures/plan-example.yaml'), 'utf8');

describe('YAML serialiser (AM-02)', () => {
  test('parses the plan example into the same object as the JSON fixture', () => {
    expect(parseSpecYaml(canonical)).toEqual({ spec: example, errors: [] });
  });

  test('round-trips the plan example text exactly', () => {
    expect(stringifySpecYaml(parseSpecYaml(canonical).spec)).toBe(canonical);
  });

  test('object round-trip keeps awkward values intact', () => {
    const awkward = {
      spec: 'srckube/v1',
      testCase: 'TC-7',
      application: 'shop',
      steps: [
        { fill: { element: 'Form.Note', value: 'a: b, {c} [d] #e "quoted" \'single\' $${literal}' } },
        { fill: { element: 'Form.Empty', value: '' } },
        { fill: { element: 'Form.Number', value: '0042' } },
        { fill: { element: 'Form.Bool', value: 'true' } },
        { fill: { element: 'Form.Lines', value: 'line one\nline two' } },
        {
          'api.request': {
            method: 'POST',
            url: 'http://x/y',
            headers: { 'X-Trace': 'yes' },
            body: { a: [1, 'two', null], b: { c: true } },
            save: { id: '$.data.id' }
          }
        },
        { 'expect.value': { of: '${vars.id}', equals: 'abc' } }
      ]
    };
    const text = stringifySpecYaml(awkward);
    expect(parseSpecYaml(text)).toEqual({ spec: awkward, errors: [] });
  });

  test('writes one line per step even when the step is long', () => {
    const lines = stringifySpecYaml(example).trimEnd().split('\n');
    expect(lines).toHaveLength(4 + example.steps.length);
  });

  test('duplicate keys are an error', () => {
    const { spec, errors } = parseSpecYaml(canonical.replace('testCase: TC-12', 'testCase: TC-12\ntestCase: TC-13'));
    expect(spec).toBeNull();
    expect(errors[0].path).toBe('yaml');
  });

  test('syntax error reports its line', () => {
    const { spec, errors } = parseSpecYaml('spec: srckube/v1\nsteps:\n  - open: { url: "x"\n');
    expect(spec).toBeNull();
    expect(errors[0].path).toBe('yaml');
    expect(errors[0].message).toMatch(/line \d+/);
  });

  test('custom tags are refused, not executed or coerced', () => {
    const { spec, errors } = parseSpecYaml(canonical.replace('application: web-shop', 'application: !!js/function "x"'));
    expect(spec).toBeNull();
    expect(errors[0].path).toBe('yaml');
  });

  test('a second document is an error', () => {
    expect(parseSpecYaml(`${canonical}---\nspec: srckube/v1\n`).spec).toBeNull();
  });

  test('invalid spec returns validation errors and spec null', () => {
    const { spec, errors } = parseSpecYaml(canonical.replace('click: { element: Login.SignIn }', 'clik: { element: Login.SignIn }'));
    expect(spec).toBeNull();
    expect(errors).toEqual([expect.objectContaining({ path: 'steps[3]' })]);
  });
});
