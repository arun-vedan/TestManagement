// AD-12: lint flags unknown elements, unbound references, missing assertions
// and empty fields before a run. It never blocks a save.
import { lintSpec, LintContext } from '../lint';
import { AutomationSpec, Step } from '../spec';

const spec = (steps: Step[], application = 'shop'): AutomationSpec => ({ spec: 'srckube/v1', testCase: 'TC-12', application, steps });
const assertion: Step = { expect: { element: 'Home.Banner', visible: true } };
const ctx = (over: Partial<LintContext> = {}): LintContext => ({
    elementNames: ['Login.Email', 'Login.SignIn', 'Home.Banner'],
    environment: { name: 'Staging', url: 'https://staging.test', variables: ['user'], secrets: ['password'] },
    ...over
});
const messages = (s: AutomationSpec, c: LintContext) => lintSpec(s, c).map((w) => w.message);

describe('lintSpec', () => {
    it('finds nothing wrong in a clean test', () => {
        const s = spec([
            { open: { url: '${env.baseUrl}/login' } },
            { fill: { element: 'Login.Email', value: '${env.user}' } },
            { fill: { element: 'Login.Email', value: '${secret.password}' } },
            { click: { element: 'Login.SignIn' } },
            assertion
        ]);
        expect(lintSpec(s, ctx())).toEqual([]);
    });

    it('flags an element the object repository does not have, with its step', () => {
        expect(lintSpec(spec([{ click: { element: 'Login.Gone' } }, assertion]), ctx())).toEqual([
            { stepIndex: 0, message: 'Step 1: Login.Gone is not in the object repository for shop' }
        ]);
    });

    it('skips the element check while the element list is unknown', () => {
        expect(lintSpec(spec([{ click: { element: 'Login.Gone' } }, assertion]), ctx({ elementNames: null }))).toEqual([]);
    });

    it('flags env and secret references the environment does not define', () => {
        const s = spec([{ fill: { element: 'Login.Email', value: '${env.nope} ${secret.token}' } }, assertion]);
        expect(messages(s, ctx())).toEqual([
            'Step 1: ${env.nope} has no value in Staging',
            'Step 1: ${secret.token} has no value in Staging'
        ]);
    });

    it('binds baseUrl only when the environment has a URL', () => {
        const s = spec([{ open: { url: '${env.baseUrl}' } }, assertion]);
        expect(messages(s, ctx({ environment: { name: 'Dev', variables: [], secrets: [] } }))).toEqual(['Step 1: ${env.baseUrl} has no value in Dev']);
    });

    it('says an env or secret reference needs an environment when none is chosen', () => {
        const s = spec([{ fill: { element: 'Login.Email', value: '${env.user}' } }, { fill: { element: 'Login.Email', value: '${secret.p}' } }, assertion]);
        expect(messages(s, ctx({ environment: null }))).toEqual(['Step 1: ${env.user} needs an environment', 'Step 2: ${secret.p} needs an environment']);
    });

    it('flags data references when the test case has no dataset', () => {
        expect(messages(spec([{ fill: { element: 'Login.Email', value: '${data.email}' } }, assertion]), ctx())).toEqual([
            'Step 1: ${data.email} has no value: the test case has no dataset'
        ]);
    });

    it('accepts vars saved by an earlier API step only', () => {
        const s = spec([
            { fill: { element: 'Login.Email', value: '${vars.token}' } },
            { apiRequest: { method: 'GET', url: '/x', save: { token: '$.token' } } },
            { fill: { element: 'Login.Email', value: '${vars.token}' } },
            assertion
        ]);
        expect(messages(s, ctx())).toEqual(['Step 1: ${vars.token} is not saved by an earlier step']);
    });

    it('ignores an escaped $${ and looks inside API steps too', () => {
        const s = spec([{ fill: { element: 'Login.Email', value: 'cost $${env.x}' } }, { apiRequest: { method: 'POST', url: '/x', body: { a: '${data.q}' } } }, assertion]);
        expect(messages(s, ctx())).toEqual(['Step 2: ${data.q} has no value: the test case has no dataset']);
    });

    it('flags a test with no assertion', () => {
        expect(messages(spec([{ click: { element: 'Login.SignIn' } }]), ctx())).toEqual(['The test has no assertion (an Expect step)']);
        expect(messages(spec([{ expectValue: { of: '1', equals: 1 } }]), ctx())).toEqual([]);
    });

    it('flags empty required fields', () => {
        const s = spec([
            { open: { url: '' } },
            { click: { element: '' } },
            { select: { element: 'Login.Email', option: '' } },
            { expect: { element: 'Home.Banner', contains: '' } },
            { fill: { element: 'Login.Email', value: '' } }
        ]);
        expect(messages(s, ctx())).toEqual([
            'Step 1: the URL is empty',
            'Step 2: the element is empty',
            'Step 3: the option is empty',
            'Step 4: the text is empty'
        ]);
    });

    it('skips the element check until an application is chosen', () => {
        expect(messages(spec([{ click: { element: 'Login.Gone' } }, assertion], ''), ctx())).toEqual([]);
    });

    it('reports a reference repeated in one step once', () => {
        expect(messages(spec([{ fill: { element: 'Login.Email', value: '${data.a} ${data.a}' } }, assertion]), ctx())).toEqual([
            'Step 1: ${data.a} has no value: the test case has no dataset'
        ]);
    });
});

// Phase 1 editor depth (AD-04 – AD-07).
describe('lintSpec: editor depth', () => {
    const E = { element: 'Login.Email' };
    it('a captured variable is saved for later steps', () => {
        const s = spec([{ capture: { element: 'Login.Email', as: 'mail' } }, { fill: { ...E, value: '${vars.mail}' } }, { expectTitle: { contains: 'x' } }]);
        expect(messages(s, ctx())).toEqual([]);
    });

    it('${params.x} works only in a group, and must be declared there', () => {
        const s = spec([{ fill: { ...E, value: '${params.user}' } }, { expectUrl: { contains: '/' } }]);
        expect(messages(s, ctx())).toEqual(['Step 1: ${params.user} works only inside a step group']);
        expect(messages(s, ctx({ params: ['user'] }))).toEqual([]);
        expect(messages(s, ctx({ params: [] }))).toEqual(['Step 1: ${params.user} is not a parameter of this group']);
    });

    it('a group with no automated steps, or a missing parameter, is flagged', () => {
        const groups = { 'SS-4': { title: 'Log in', params: ['user'] } };
        const unknown = spec([{ useGroup: { group: 'SS-9' } }, { expectUrl: { contains: '/' } }]);
        expect(messages(unknown, ctx({ groups }))).toEqual(['Step 1: SS-9 has no automated steps yet']);
        const missing = spec([{ useGroup: { group: 'SS-4' } }, { expectUrl: { contains: '/' } }]);
        expect(messages(missing, ctx({ groups }))).toEqual(['Step 1: "Log in" needs a value for user']);
        const fine = spec([{ useGroup: { group: 'SS-4', with: [{ name: 'user', value: 'a' }] } }, { expectUrl: { contains: '/' } }]);
        expect(messages(fine, ctx({ groups }))).toEqual([]);
    });

    it('a long fixed wait is discouraged; empty new fields are flagged', () => {
        const s = spec([{ wait: { seconds: 12 } }, { expectUrl: { contains: '' } }, { capture: { element: 'Login.Email', as: '' } }, { useGroup: { group: '' } }, { expect: { ...E, attribute: { name: '', equals: 'x' } } }]);
        expect(messages(s, ctx())).toEqual([
            'Step 1: a fixed wait of 12 s slows every run; prefer waiting for an element',
            'Step 2: the text is empty',
            'Step 3: the variable name is empty',
            'Step 4: the group is empty',
            'Step 5: the attribute name is empty'
        ]);
    });

    it('a data reference is checked against the dataset columns when they are known', () => {
        const s = spec([{ fill: { ...E, value: '${data.email}' } }, { fill: { ...E, value: '${data.phone}' } }, { expectUrl: { contains: '/' } }]);
        // PB-06: Run carries the dataset's rows, so a known column needs no warning.
        expect(messages(s, ctx({ dataColumns: ['email'] }))).toEqual(["Step 2: ${data.phone} is not a column of the test case's dataset"]);
        expect(messages(s, ctx())).toEqual([
            'Step 1: ${data.email} has no value: the test case has no dataset',
            'Step 2: ${data.phone} has no value: the test case has no dataset'
        ]);
    });

    it('URL, title, value, attribute and count checks are assertions', () => {
        expect(messages(spec([{ expectTitle: { equals: 'Home' } }]), ctx())).toEqual([]);
        expect(messages(spec([{ expect: { ...E, count: 0 } }]), ctx())).toEqual([]);
    });
});
