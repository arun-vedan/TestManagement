import { AutomationSpec, Step, stepElement, stepKeyword } from './spec';

// AD-12: what is likely to go wrong before a run, computed as the steps change.
// Warnings only: a save is never refused for them (the recorder saves steps
// before their elements exist). The reference rule matches
// backend/shared/automation-spec/references.js: ${ns.name}, and "$${" is a
// literal that starts no reference.

export interface LintWarning {
    stepIndex?: number;
    message: string;
}

export interface LintEnvironment {
    name?: string;
    url?: string;
    /** Variable names the environment defines (baseUrl comes from url). */
    variables: string[];
    /** Secret names only: values never reach the browser. */
    secrets: string[];
}

export interface LintContext {
    /** "Page.Name" of the application's elements; null while unknown. */
    elementNames: string[] | null;
    /** The chosen environment, or null for none. */
    environment: LintEnvironment | null;
}

const REF_RE = /^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)$/;

function referencesIn(value: string): Array<{ namespace: string; name: string; raw: string }> {
    const out: Array<{ namespace: string; name: string; raw: string }> = [];
    let i = 0;
    while (i < value.length) {
        if (value.startsWith('$${', i)) {
            i += 3;
            continue;
        }
        if (!value.startsWith('${', i)) {
            i += 1;
            continue;
        }
        const end = value.indexOf('}', i + 2);
        if (end === -1) break;
        const m = REF_RE.exec(value.slice(i + 2, end));
        if (m) out.push({ namespace: m[1], name: m[2], raw: value.slice(i, end + 1) });
        i = end + 1;
    }
    return out;
}

function stringsIn(node: unknown, out: string[] = []): string[] {
    if (typeof node === 'string') out.push(node);
    else if (Array.isArray(node)) node.forEach((v) => stringsIn(v, out));
    else if (node && typeof node === 'object') Object.values(node).forEach((v) => stringsIn(v, out));
    return out;
}

function emptyField(step: Step): string | null {
    if ('open' in step) return step.open.url.trim() ? null : 'the URL';
    if (stepElement(step) === '') return 'the element';
    if ('select' in step && !step.select.option.trim()) return 'the option';
    if ('expect' in step && step.expect.contains !== undefined && !step.expect.contains.trim()) return 'the text';
    return null;
}

export function lintSpec(spec: AutomationSpec, ctx: LintContext): LintWarning[] {
    const warnings: LintWarning[] = [];
    const known = ctx.elementNames ? new Set(ctx.elementNames) : null;
    const env = ctx.environment;
    const envVars = new Set(env ? [...env.variables, ...(env.url ? ['baseUrl'] : [])] : []);
    const secrets = new Set(env ? env.secrets : []);
    const envLabel = env?.name || 'the chosen environment';
    const saved = new Set<string>();

    spec.steps.forEach((step, index) => {
        const n = index + 1;
        const seen = new Set<string>();
        const add = (message: string) => {
            if (seen.has(message)) return;
            seen.add(message);
            warnings.push({ stepIndex: index, message: `Step ${n}: ${message}` });
        };

        const empty = emptyField(step);
        if (empty) add(`${empty} is empty`);

        const element = stepElement(step);
        if (element && known && spec.application && !known.has(element)) add(`${element} is not in the object repository for ${spec.application}`);

        for (const value of stringsIn(step)) {
            for (const ref of referencesIn(value)) {
                if (ref.namespace === 'env' || ref.namespace === 'secret') {
                    const bound = ref.namespace === 'env' ? envVars : secrets;
                    if (!env) add(`${ref.raw} needs an environment`);
                    else if (!bound.has(ref.name)) add(`${ref.raw} has no value in ${envLabel}`);
                } else if (ref.namespace === 'data') {
                    add(`${ref.raw} has no value: runs from here carry no data row yet`);
                } else if (ref.namespace === 'vars' && !saved.has(ref.name)) {
                    add(`${ref.raw} is not saved by an earlier step`);
                }
            }
        }

        if ('apiRequest' in step && step.apiRequest.save) Object.keys(step.apiRequest.save).forEach((k) => saved.add(k));
    });

    const asserts = spec.steps.some((s) => ['expect', 'expectValue'].includes(stepKeyword(s)));
    if (!asserts) warnings.push({ message: 'The test has no assertion (an Expect step)' });
    return warnings;
}
