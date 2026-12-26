// AD-02: steps read as plain sentences, and the editor builds them from a
// keyword plus typed fields.
import { describeStep, blankStep, switchKeyword, setStepElement, isEditable, stepKeyword, stepElement, EDITABLE_KEYWORDS, Step } from '../spec';

describe('describeStep', () => {
    const cases: Array<[Step, string]> = [
        [{ open: { url: 'https://shop.test/login' } }, 'Open https://shop.test/login'],
        [{ click: { element: 'Login.SignIn' } }, 'Click Login.SignIn'],
        [{ fill: { element: 'Login.Email', value: '${env.user}' } }, 'Fill Login.Email with "${env.user}"'],
        [{ fill: { element: 'Login.Email', value: '' } }, 'Fill Login.Email with ""'],
        [{ select: { element: 'Cart.Size', option: 'Large' } }, 'Select "Large" in Cart.Size'],
        [{ press: { element: 'Search.Box', key: 'Enter' } }, 'Press Enter in Search.Box'],
        [{ expect: { element: 'Home.Banner', visible: true } }, 'Expect Home.Banner to be visible'],
        [{ expect: { element: 'Home.Banner', contains: 'Welcome' } }, 'Expect Home.Banner to contain "Welcome"'],
        [{ apiRequest: { method: 'GET', url: '/api/health' } }, 'Call GET /api/health (API step)'],
        [{ expectValue: { of: '${vars.count}', greaterThan: 2 } }, 'Expect ${vars.count} greater than 2 (API check)'],
        [{ expectValue: { of: '${vars.name}', equals: 'x' } }, 'Expect ${vars.name} equals "x" (API check)']
    ];
    it.each(cases)('%j reads as a sentence', (step, sentence) => {
        expect(describeStep(step)).toBe(sentence);
    });
});

describe('step helpers', () => {
    it('lists the keywords the editor offers, in order', () => {
        expect(EDITABLE_KEYWORDS).toEqual(['open', 'click', 'fill', 'select', 'press', 'expect']);
    });

    it('gives a blank step for each keyword', () => {
        expect(blankStep('open')).toEqual({ open: { url: '' } });
        expect(blankStep('click')).toEqual({ click: { element: '' } });
        expect(blankStep('fill')).toEqual({ fill: { element: '', value: '' } });
        expect(blankStep('select')).toEqual({ select: { element: '', option: '' } });
        expect(blankStep('press')).toEqual({ press: { element: '', key: 'Enter' } });
        expect(blankStep('expect')).toEqual({ expect: { element: '', visible: true } });
    });

    it('keeps the element when switching between keywords that both have one', () => {
        expect(switchKeyword({ click: { element: 'Login.Email' } }, 'fill')).toEqual({ fill: { element: 'Login.Email', value: '' } });
        expect(switchKeyword({ fill: { element: 'Login.Email', value: 'x' } }, 'expect')).toEqual({ expect: { element: 'Login.Email', visible: true } });
        expect(switchKeyword({ click: { element: 'Login.Email' } }, 'open')).toEqual({ open: { url: '' } });
        expect(switchKeyword({ open: { url: 'x' } }, 'click')).toEqual({ click: { element: '' } });
    });

    it('knows the keyword, the element and whether the editor can edit a step', () => {
        expect(stepKeyword({ press: { element: 'A.b', key: 'Tab' } })).toBe('press');
        expect(stepElement({ press: { element: 'A.b', key: 'Tab' } })).toBe('A.b');
        expect(stepElement({ open: { url: 'x' } })).toBeUndefined();
        expect(isEditable({ click: { element: 'A.b' } })).toBe(true);
        expect(isEditable({ apiRequest: { method: 'GET', url: '/x' } })).toBe(false);
        expect(isEditable({ expectValue: { of: 'x', equals: 1 } })).toBe(false);
    });
});

describe('setStepElement', () => {
    it('replaces the element and keeps every other field', () => {
        expect(setStepElement({ fill: { element: '', value: 'x' } }, 'Cart.Qty')).toEqual({ fill: { element: 'Cart.Qty', value: 'x' } });
        expect(setStepElement({ expect: { element: 'A.B', contains: 'hi' } }, 'C.D')).toEqual({ expect: { element: 'C.D', contains: 'hi' } });
    });

    it('leaves a step with no element unchanged', () => {
        expect(setStepElement({ open: { url: 'u' } }, 'C.D')).toEqual({ open: { url: 'u' } });
    });
});
