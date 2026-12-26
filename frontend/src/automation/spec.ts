// The srckube/v1 step spec (AM-02), frontend mirror.
//
// Source of truth: backend/shared/automation-spec (schema.js, index.d.ts). The
// CRA build cannot import across that package boundary, so these types are
// copied by hand, the same rule as permissions.ts. The server validates every
// save, so a drift here shows up as a field error, never as a stored bad spec.

export type PressKey = 'Enter' | 'Tab' | 'Escape';
export const PRESS_KEYS: PressKey[] = ['Enter', 'Tab', 'Escape'];

export interface OpenStep { open: { url: string } }
export interface ClickStep { click: { element: string } }
export interface FillStep { fill: { element: string; value: string } }
export interface SelectStep { select: { element: string; option: string } }
export interface PressStep { press: { element: string; key: PressKey } }
export interface ExpectStep { expect: { element: string; visible?: true; contains?: string } }
export interface ApiRequestStep {
    apiRequest: {
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
        url: string;
        auth?: string;
        headers?: Record<string, string>;
        body?: unknown;
        save?: Record<string, string>;
    };
}
export interface ExpectValueStep {
    expectValue: { of: string; equals?: unknown; notEquals?: unknown; greaterThan?: number; lessThan?: number; contains?: string };
}

export type Step = OpenStep | ClickStep | FillStep | SelectStep | PressStep | ExpectStep | ApiRequestStep | ExpectValueStep;

export interface AutomationSpec {
    spec: 'srckube/v1';
    testCase: string;
    application: string;
    steps: Step[];
}

/** The keywords the no-code editor authors. API steps are shown, kept, but not edited here. */
export const EDITABLE_KEYWORDS = ['open', 'click', 'fill', 'select', 'press', 'expect'] as const;
export type EditableKeyword = (typeof EDITABLE_KEYWORDS)[number];

export const KEYWORD_LABELS: Record<EditableKeyword, string> = {
    open: 'Open',
    click: 'Click',
    fill: 'Fill',
    select: 'Select',
    press: 'Press',
    expect: 'Expect'
};

export function stepKeyword(step: Step): string {
    return Object.keys(step)[0];
}

export function isEditable(step: Step): boolean {
    return (EDITABLE_KEYWORDS as readonly string[]).includes(stepKeyword(step));
}

export function stepElement(step: Step): string | undefined {
    const body = (step as unknown as Record<string, Record<string, unknown>>)[stepKeyword(step)];
    return body && typeof body.element === 'string' ? body.element : undefined;
}

export function blankStep(keyword: EditableKeyword, element = ''): Step {
    switch (keyword) {
        case 'open':
            return { open: { url: '' } };
        case 'click':
            return { click: { element } };
        case 'fill':
            return { fill: { element, value: '' } };
        case 'select':
            return { select: { element, option: '' } };
        case 'press':
            return { press: { element, key: 'Enter' } };
        case 'expect':
            return { expect: { element, visible: true } };
    }
}

/** A blank step of the new keyword, keeping the element when both keywords have one. */
export function switchKeyword(step: Step, keyword: EditableKeyword): Step {
    return blankStep(keyword, stepElement(step) ?? '');
}

/** The same step naming another element; a step with no element is returned as it is. */
export function setStepElement(step: Step, element: string): Step {
    const keyword = stepKeyword(step);
    const body = (step as unknown as Record<string, Record<string, unknown>>)[keyword];
    if (!body || typeof body.element !== 'string') return step;
    return { [keyword]: { ...body, element } } as unknown as Step;
}

const quoted = (v: unknown) => JSON.stringify(v);

export function describeStep(step: Step): string {
    if ('open' in step) return `Open ${step.open.url}`;
    if ('click' in step) return `Click ${step.click.element}`;
    if ('fill' in step) return `Fill ${step.fill.element} with ${quoted(step.fill.value)}`;
    if ('select' in step) return `Select ${quoted(step.select.option)} in ${step.select.element}`;
    if ('press' in step) return `Press ${step.press.key} in ${step.press.element}`;
    if ('expect' in step) {
        return step.expect.contains !== undefined
            ? `Expect ${step.expect.element} to contain ${quoted(step.expect.contains)}`
            : `Expect ${step.expect.element} to be visible`;
    }
    if ('apiRequest' in step) return `Call ${step.apiRequest.method} ${step.apiRequest.url} (API step)`;
    if ('expectValue' in step) {
        const ev = step.expectValue;
        const check =
            'equals' in ev ? `equals ${quoted(ev.equals)}`
            : 'notEquals' in ev ? `does not equal ${quoted(ev.notEquals)}`
            : 'greaterThan' in ev ? `greater than ${ev.greaterThan}`
            : 'lessThan' in ev ? `less than ${ev.lessThan}`
            : `contains ${quoted(ev.contains)}`;
        return `Expect ${ev.of} ${check} (API check)`;
    }
    return 'Unknown step';
}
