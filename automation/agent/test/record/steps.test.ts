import { Recording } from '../../src/record/steps';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { validateSpec } = require('../../../../backend/shared/automation-spec');

const BASE = 'https://shop.test';
const rec = () => new Recording({ baseUrl: BASE });

describe('Recording (RC-02, RC-04)', () => {
  test('an open under the base URL is relative to ${env.baseUrl}; repeated fills collapse', () => {
    const r = rec();
    r.add({ kind: 'open', url: `${BASE}/login?next=%2Fhome` });
    r.add({ kind: 'fill', element: 'Login.Email', value: 'a', sensitive: false });
    r.add({ kind: 'fill', element: 'Login.Email', value: 'ann@example.com', sensitive: false });
    r.add({ kind: 'click', element: 'Login.SignIn' });
    expect(r.spec('TC-3', 'web-shop').steps).toEqual([
      { open: { url: '${env.baseUrl}/login?next=%2Fhome' } },
      { fill: { element: 'Login.Email', value: 'ann@example.com' } },
      { click: { element: 'Login.SignIn' } }
    ]);
    expect(r.stepCount).toBe(3);
  });

  test('an open elsewhere stays literal', () => {
    const r = rec();
    r.add({ kind: 'open', url: 'https://other.test/x' });
    expect(r.spec('TC-3', 'web-shop').steps).toEqual([{ open: { url: 'https://other.test/x' } }]);
  });

  test('a sensitive fill becomes a secret reference and holds no value', () => {
    const r = rec();
    r.add({ kind: 'fill', element: 'Login.Password', sensitive: true });
    expect(r.spec('TC-3', 'web-shop').steps).toEqual([{ fill: { element: 'Login.Password', value: '${secret.loginPassword}' } }]);
  });

  test('Data turns the last fill into a column and keeps the value only as a sample', () => {
    const r = rec();
    r.add({ kind: 'fill', element: 'Login.Email', value: 'ann@example.com', sensitive: false });
    r.add({ kind: 'data', column: 'email' });
    expect(r.spec('TC-3', 'web-shop').steps).toEqual([{ fill: { element: 'Login.Email', value: '${data.email}' } }]);
    expect(r.samples).toEqual([{ column: 'email', value: 'ann@example.com' }]);
  });

  test('Secret turns the last fill into a secret and forgets the value', () => {
    const r = rec();
    r.add({ kind: 'fill', element: 'Login.Email', value: 'top-secret-value', sensitive: false });
    r.add({ kind: 'secret' });
    expect(r.spec('TC-3', 'web-shop').steps).toEqual([{ fill: { element: 'Login.Email', value: '${secret.loginEmail}' } }]);
    expect(JSON.stringify(r)).not.toContain('top-secret-value');
  });

  test('Data with no fill before it is a note and changes nothing', () => {
    const r = rec();
    r.add({ kind: 'click', element: 'Login.SignIn' });
    r.add({ kind: 'data', column: 'x' });
    expect(r.notes).toEqual(['Data/Secret needs a typed value first']);
    expect(r.spec('TC-3', 'web-shop').steps).toEqual([{ click: { element: 'Login.SignIn' } }]);
  });

  test('an unsupported action is a note, not a step', () => {
    const r = rec();
    r.add({ kind: 'unsupported', what: 'file upload' });
    expect(r.notes).toEqual(['not recorded yet: file upload']);
    expect(r.stepCount).toBe(0);
  });

  test('select, press and assertions become their steps', () => {
    const r = rec();
    r.add({ kind: 'select', element: 'Login.RememberMeFor', option: '30 days' });
    r.add({ kind: 'press', element: 'Home.Search', key: 'Enter' });
    r.add({ kind: 'assert', element: 'Home.Banner', contains: 'Welcome' });
    r.add({ kind: 'assert', element: 'Home.Banner', visible: true });
    expect(r.spec('TC-3', 'web-shop').steps).toEqual([
      { select: { element: 'Login.RememberMeFor', option: '30 days' } },
      { press: { element: 'Home.Search', key: 'Enter' } },
      { expect: { element: 'Home.Banner', contains: 'Welcome' } },
      { expect: { element: 'Home.Banner', visible: true } }
    ]);
  });

  test('an Assert whose text was cleared checks visibility instead (review: empty values fail the save)', () => {
    const r = rec();
    r.add({ kind: 'assert', element: 'Home.Banner', contains: '  ' });
    expect(r.spec('TC-3', 'web-shop').steps).toEqual([{ expect: { element: 'Home.Banner', visible: true } }]);
  });

  test('an option with no label is a note, not a step the save would refuse', () => {
    const r = rec();
    r.add({ kind: 'select', element: 'Login.Plan', option: '' });
    expect(r.stepCount).toBe(0);
    expect(r.notes).toEqual(['not recorded yet: an option with no label']);
  });

  test('rename rewrites every step that uses the element', () => {
    const r = rec();
    r.add({ kind: 'fill', element: 'Login.Email', value: 'x', sensitive: false });
    r.add({ kind: 'assert', element: 'Login.Email', visible: true });
    r.rename('Login.Email', 'Login.Email2');
    expect(JSON.stringify(r.spec('TC-3', 'web-shop').steps)).not.toContain('"Login.Email"');
    expect(r.spec('TC-3', 'web-shop').steps).toHaveLength(2);
  });

  test('add returns one readable line, and never the typed secret', () => {
    const r = rec();
    expect(r.add({ kind: 'click', element: 'Login.SignIn' })).toBe('1. Click Login.SignIn');
    expect(r.add({ kind: 'fill', element: 'Login.Password', sensitive: true })).toBe('2. Fill Login.Password with ${secret.loginPassword}');
  });

  test('the spec is a valid srckube/v1 spec', () => {
    const r = rec();
    r.add({ kind: 'open', url: `${BASE}/login` });
    r.add({ kind: 'fill', element: 'Login.Password', sensitive: true });
    r.add({ kind: 'select', element: 'Login.RememberMeFor', option: '1 day' });
    r.add({ kind: 'press', element: 'Login.Password', key: 'Enter' });
    expect(validateSpec(r.spec('TC-3', 'web-shop'))).toEqual({ valid: true, errors: [] });
  });
});
