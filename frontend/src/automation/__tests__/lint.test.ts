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

    it('flags data references: runs from here carry no data row yet', () => {
        expect(messages(spec([{ fill: { element: 'Login.Email', value: '${data.email}' } }, assertion]), ctx())).toEqual([
            'Step 1: ${data.email} has no value: runs from here carry no data row yet'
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
        expect(messages(s, ctx())).toEqual(['Step 2: ${data.q} has no value: runs from here carry no data row yet']);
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
            'Step 1: ${data.a} has no value: runs from here carry no data row yet'
        ]);
    });
});
