// OR-01/OR-02: grouping the object repository and checking an element form.
import { checkElementForm, groupElements, LOCATOR_STRATEGIES, locatorLabel } from '../elements';

const el = (application: string, page: string, name: string) => ({
    elementId: `EL-${application}-${page}-${name}`,
    application,
    page,
    name,
    locators: [{ strategy: 'css', value: '#x' }]
});

describe('groupElements', () => {
    it('groups by application, then page, each sorted by name', () => {
        const groups = groupElements([el('shop', 'Login', 'SignIn'), el('admin', 'Home', 'Menu'), el('shop', 'Cart', 'Total'), el('shop', 'Login', 'Email')]);
        expect(groups.map((a) => a.application)).toEqual(['admin', 'shop']);
        const shop = groups[1];
        expect(shop.pages.map((p) => p.page)).toEqual(['Cart', 'Login']);
        expect(shop.pages[1].elements.map((e) => e.name)).toEqual(['Email', 'SignIn']);
        expect(shop.count).toBe(3);
    });

    it('is empty for no elements', () => {
        expect(groupElements([])).toEqual([]);
    });
});

describe('checkElementForm', () => {
    const ok = { application: 'shop', page: 'Login', name: 'SignIn', locators: [{ strategy: 'testId', value: 'sign-in' }] };

    it('accepts a complete element', () => {
        expect(checkElementForm(ok)).toEqual({});
    });

    it('needs an application of 1 to 100 characters', () => {
        expect(checkElementForm({ ...ok, application: '' }).application).toMatch(/application/i);
        expect(checkElementForm({ ...ok, application: 'x'.repeat(101) }).application).toMatch(/100/);
    });

    it('needs page and name to start with a letter and hold only letters, digits and _', () => {
        expect(checkElementForm({ ...ok, page: '1Login' }).page).toMatch(/letter/);
        expect(checkElementForm({ ...ok, name: 'Sign In' }).name).toMatch(/letter/);
        expect(checkElementForm({ ...ok, name: '' }).name).toBeDefined();
    });

    it('needs 1 to 10 locators, each with a value', () => {
        expect(checkElementForm({ ...ok, locators: [] }).locators).toMatch(/at least one/i);
        expect(checkElementForm({ ...ok, locators: Array(11).fill(ok.locators[0]) }).locators).toMatch(/10/);
        expect(checkElementForm({ ...ok, locators: [{ strategy: 'css', value: ' ' }] }).locators).toMatch(/value/);
    });
});

describe('locator strategies', () => {
    it('are the six the server accepts, in its order, with plain labels', () => {
        expect(LOCATOR_STRATEGIES.map((s) => s.value)).toEqual(['role', 'testId', 'label', 'text', 'css', 'xpath']);
        expect(locatorLabel('testId')).toBe('Test id');
        expect(locatorLabel('unknown')).toBe('unknown');
    });
});
