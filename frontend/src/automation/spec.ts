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
export interface ExpectStep {
    expect: { element: string; visible?: true; contains?: string; value?: string; attribute?: { name: string; equals: string }; count?: number };
}
// Phase 1 editor depth (AD-04 – AD-07).
export interface ExpectUrlStep { expectUrl: { equals?: string; contains?: string } }
export interface ExpectTitleStep { expectTitle: { equals?: string; contains?: string } }
export type WaitState = 'visible' | 'hidden' | 'enabled';
export const WAIT_STATES: WaitState[] = ['visible', 'hidden', 'enabled'];
export interface WaitStep { wait: { element?: string; until?: WaitState; timeoutSeconds?: number; seconds?: number } }
export interface CaptureStep { capture: { element: string; as: string; attribute?: string } }
export interface UseGroupStep { useGroup: { group: string; with?: Array<{ name: string; value: string }> } }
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

export type Step = OpenStep | ClickStep | FillStep | SelectStep | PressStep | ExpectStep | ApiRequestStep | ExpectValueStep | ExpectUrlStep | ExpectTitleStep | WaitStep | CaptureStep | UseGroupStep;

export interface AutomationSpec {
    spec: 'srckube/v1';
    testCase: string;
    application: string;
    steps: Step[];
}

/** The keywords the no-code editor authors. API steps are shown, kept, but not edited here. */
export const EDITABLE_KEYWORDS = ['open', 'click', 'fill', 'select', 'press', 'expect', 'expectUrl', 'expectTitle', 'capture', 'wait', 'useGroup'] as const;
export type EditableKeyword = (typeof EDITABLE_KEYWORDS)[number];
/** AD-07 / AD-05: shown in the keyword menu only with "Advanced" on (or when a step already uses one). */
export const ADVANCED_KEYWORDS: EditableKeyword[] = ['wait', 'useGroup'];

export const KEYWORD_LABELS: Record<EditableKeyword, string> = {
    open: 'Open',
    click: 'Click',
    fill: 'Fill',
    select: 'Select',
    press: 'Press',
    expect: 'Expect',
    expectUrl: 'Check URL',
    expectTitle: 'Check title',
    capture: 'Capture',
    wait: 'Wait',
    useGroup: 'Use group'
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
        case 'expectUrl':
            return { expectUrl: { contains: '' } };
        case 'expectTitle':
            return { expectTitle: { contains: '' } };
        case 'capture':
            return { capture: { element, as: '' } };
        case 'wait':
            return { wait: { element, until: 'visible' } };
        case 'useGroup':
            return { useGroup: { group: '' } };
    }
}

/** AD-04: the variables steps before `index` save (capture's `as`, an API step's `save`). */
export function savedVariables(steps: Step[], index: number): string[] {
    const names: string[] = [];
    steps.slice(0, index).forEach((s) => {
        if ('capture' in s && s.capture.as) names.push(s.capture.as);
        if ('apiRequest' in s && s.apiRequest.save) names.push(...Object.keys(s.apiRequest.save));
    });
    return names.filter((n, i) => names.indexOf(n) === i);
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

export function describeStep(step: Step, groupTitles: Record<string, string> = {}): string {
    if ('open' in step) return `Open ${step.open.url}`;
    if ('click' in step) return `Click ${step.click.element}`;
    if ('fill' in step) return `Fill ${step.fill.element} with ${quoted(step.fill.value)}`;
    if ('select' in step) return `Select ${quoted(step.select.option)} in ${step.select.element}`;
    if ('press' in step) return `Press ${step.press.key} in ${step.press.element}`;
    if ('expect' in step) {
        const e = step.expect;
        if (e.value !== undefined) return `Expect ${e.element} to have the value ${quoted(e.value)}`;
        if (e.attribute) return `Expect ${e.element}'s ${e.attribute.name} to be ${quoted(e.attribute.equals)}`;
        if (e.count !== undefined) return `Expect ${e.count} of ${e.element}`;
        return e.contains !== undefined ? `Expect ${e.element} to contain ${quoted(e.contains)}` : `Expect ${e.element} to be visible`;
    }
    if ('expectUrl' in step || 'expectTitle' in step) {
        const what = 'expectUrl' in step ? 'URL' : 'title';
        const b = 'expectUrl' in step ? step.expectUrl : step.expectTitle;
        return b.equals !== undefined ? `Expect the page ${what} to be ${quoted(b.equals)}` : `Expect the page ${what} to contain ${quoted(b.contains ?? '')}`;
    }
    if ('wait' in step) {
        const w = step.wait;
        if (w.seconds !== undefined) return `Wait ${w.seconds} s`;
        return `Wait until ${w.element} is ${w.until}${w.timeoutSeconds !== undefined ? ` (up to ${w.timeoutSeconds} s)` : ''}`;
    }
    if ('capture' in step) {
        const c = step.capture;
        return c.attribute ? `Capture the ${c.attribute} of ${c.element} as \${vars.${c.as}}` : `Capture ${c.element} as \${vars.${c.as}}`;
    }
    if ('useGroup' in step) {
        const g = step.useGroup;
        const title = groupTitles[g.group];
        const name = title ? `${quoted(title)} (${g.group})` : g.group;
        const params = (g.with ?? []).map((w) => `${w.name} = ${quoted(w.value)}`).join(', ');
        return `Use step group ${name}${params ? ` (${params})` : ''}`;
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
