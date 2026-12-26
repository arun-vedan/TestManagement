// AD-02: steps read as plain sentences, and the editor builds them from a
// keyword plus typed fields.
import { ADVANCED_KEYWORDS, savedVariables, describeStep, blankStep, switchKeyword, setStepElement, isEditable, stepKeyword, stepElement, EDITABLE_KEYWORDS, Step } from '../spec';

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
        expect(EDITABLE_KEYWORDS.slice(0, 6)).toEqual(['open', 'click', 'fill', 'select', 'press', 'expect']);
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

// Phase 1 editor depth (AD-04 – AD-07): the same sentences the engine reports.
describe('new keywords', () => {
    it('read as the engine reads them', () => {
        expect(describeStep({ expect: { element: 'Cart.Qty', value: '2' } })).toBe('Expect Cart.Qty to have the value "2"');
        expect(describeStep({ expect: { element: 'Cart.Go', attribute: { name: 'aria-disabled', equals: 'true' } } })).toBe('Expect Cart.Go\'s aria-disabled to be "true"');
        expect(describeStep({ expect: { element: 'Cart.Row', count: 0 } })).toBe('Expect 0 of Cart.Row');
        expect(describeStep({ expectUrl: { contains: '/cart' } })).toBe('Expect the page URL to contain "/cart"');
        expect(describeStep({ expectTitle: { equals: 'Cart' } })).toBe('Expect the page title to be "Cart"');
        expect(describeStep({ wait: { element: 'Cart.Spinner', until: 'hidden' } })).toBe('Wait until Cart.Spinner is hidden');
        expect(describeStep({ wait: { element: 'Cart.Go', until: 'enabled', timeoutSeconds: 30 } })).toBe('Wait until Cart.Go is enabled (up to 30 s)');
        expect(describeStep({ wait: { seconds: 2 } })).toBe('Wait 2 s');
        expect(describeStep({ capture: { element: 'Order.No', as: 'orderNo' } })).toBe('Capture Order.No as ${vars.orderNo}');
        expect(describeStep({ capture: { element: 'Order.Link', as: 'href', attribute: 'href' } })).toBe('Capture the href of Order.Link as ${vars.href}');
        expect(describeStep({ useGroup: { group: 'SS-4', with: [{ name: 'user', value: '${data.email}' }] } })).toBe('Use step group SS-4 (user = "${data.email}")');
        expect(describeStep({ useGroup: { group: 'SS-4' } }, { 'SS-4': 'Log in as admin' })).toBe('Use step group "Log in as admin" (SS-4)');
    });

    it('have blank steps, keep the element when switching, and wait and useGroup are advanced', () => {
        expect(blankStep('expectUrl')).toEqual({ expectUrl: { contains: '' } });
        expect(blankStep('expectTitle')).toEqual({ expectTitle: { contains: '' } });
        expect(blankStep('capture', 'Order.No')).toEqual({ capture: { element: 'Order.No', as: '' } });
        expect(blankStep('wait', 'Cart.Go')).toEqual({ wait: { element: 'Cart.Go', until: 'visible' } });
        expect(blankStep('useGroup')).toEqual({ useGroup: { group: '' } });
        expect(switchKeyword({ click: { element: 'Cart.Go' } }, 'wait')).toEqual({ wait: { element: 'Cart.Go', until: 'visible' } });
        expect(ADVANCED_KEYWORDS).toEqual(['wait', 'useGroup']);
        expect(EDITABLE_KEYWORDS).toEqual(['open', 'click', 'fill', 'select', 'press', 'expect', 'expectUrl', 'expectTitle', 'capture', 'wait', 'useGroup']);
    });

    it('savedVariables lists the variables earlier steps save, by step', () => {
        const steps = [
            { capture: { element: 'Order.No', as: 'orderNo' } },
            { apiRequest: { method: 'GET' as const, url: 'x', save: { id: '$.id' } } },
            { fill: { element: 'A.B', value: '' } }
        ];
        expect(savedVariables(steps, 0)).toEqual([]);
        expect(savedVariables(steps, 2)).toEqual(['orderNo', 'id']);
    });
});
