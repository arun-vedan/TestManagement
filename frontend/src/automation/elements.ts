import { Element, Locator } from '../api/automationApi';

// OR-01/OR-02: the object repository's shape for the screen, and the same
// element rules objectRepo enforces (backend/objectRepo/models/element.js),
// checked as the user types. The server stays the authority.

export const ELEMENT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
export const MAX_LOCATORS = 10;

export const LOCATOR_STRATEGIES: Array<{ value: string; label: string; hint: string }> = [
    { value: 'role', label: 'Role and name', hint: 'e.g. button, with the name "Sign in"' },
    { value: 'testId', label: 'Test id', hint: 'the data-testid attribute' },
    { value: 'label', label: 'Label', hint: 'the text of its form label' },
    { value: 'text', label: 'Text', hint: 'the visible text' },
    { value: 'css', label: 'CSS', hint: 'a CSS selector' },
    { value: 'xpath', label: 'XPath', hint: 'an XPath expression' }
];

export function locatorLabel(strategy: string): string {
    return LOCATOR_STRATEGIES.find((s) => s.value === strategy)?.label ?? strategy;
}

export interface PageGroup { page: string; elements: Element[] }
export interface ApplicationGroup { application: string; count: number; pages: PageGroup[] }

const byText = (a: string, b: string) => a.localeCompare(b);

export function groupElements(elements: Element[]): ApplicationGroup[] {
    const apps = new Map<string, Map<string, Element[]>>();
    for (const e of elements) {
        if (!apps.has(e.application)) apps.set(e.application, new Map());
        const pages = apps.get(e.application)!;
        if (!pages.has(e.page)) pages.set(e.page, []);
        pages.get(e.page)!.push(e);
    }
    return Array.from(apps.entries())
        .sort(([a], [b]) => byText(a, b))
        .map(([application, pages]) => ({
            application,
            count: Array.from(pages.values()).reduce((n, list) => n + list.length, 0),
            pages: Array.from(pages.entries())
                .sort(([a], [b]) => byText(a, b))
                .map(([page, list]) => ({ page, elements: [...list].sort((a, b) => byText(a.name, b.name)) }))
        }));
}

export interface ElementForm { application: string; page: string; name: string; locators: Locator[] }
export type ElementFormErrors = Partial<Record<'application' | 'page' | 'name' | 'locators', string>>;

const NAME_RULE = 'must start with a letter and hold only letters, digits and _';

export function checkLocatorList(locators: Locator[]): string | undefined {
    if (locators.length === 0) return 'Add at least one locator';
    if (locators.length > MAX_LOCATORS) return `At most ${MAX_LOCATORS} locators`;
    const blank = locators.findIndex((l) => !l.value || !l.value.trim());
    if (blank >= 0) return `Locator ${blank + 1} needs a value`;
    return undefined;
}

export function checkElementForm(form: ElementForm): ElementFormErrors {
    const errors: ElementFormErrors = {};
    const app = form.application.trim();
    if (app.length === 0) errors.application = 'Enter the application';
    else if (app.length > 100) errors.application = 'At most 100 characters';
    if (!ELEMENT_NAME.test(form.page)) errors.page = `The page ${NAME_RULE}`;
    if (!ELEMENT_NAME.test(form.name)) errors.name = `The name ${NAME_RULE}`;
    const locators = checkLocatorList(form.locators);
    if (locators) errors.locators = locators;
    return errors;
}
