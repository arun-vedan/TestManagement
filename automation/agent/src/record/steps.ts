// Turns what the tester did into srckube/v1 steps (RC-02, RC-04). Pure: the
// session names elements first, so this only shapes steps.
import { camel } from './naming';
import { Action, RecordedSpec, RecordedStep } from './types';

const NO_FILL = 'Data/Secret needs a typed value first';

function summary(step: RecordedStep): string {
  const [keyword] = Object.keys(step);
  const b = step[keyword] as Record<string, string | boolean>;
  switch (keyword) {
    case 'open':
      return `Open ${b.url}`;
    case 'click':
      return `Click ${b.element}`;
    case 'fill': {
      const v = String(b.value);
      return `Fill ${b.element} with ${v.startsWith('${') ? v : `"${v}"`}`;
    }
    case 'select':
      return `Select "${b.option}" in ${b.element}`;
    case 'press':
      return `Press ${b.key} in ${b.element}`;
    default:
      return b.visible ? `Expect ${b.element} to be visible` : `Expect ${b.element} to contain "${b.contains}"`;
  }
}

export class Recording {
  readonly samples: { column: string; value: string }[] = [];
  readonly notes: string[] = [];
  private steps: RecordedStep[] = [];
  private readonly baseUrl: string;

  constructor(opts: { baseUrl: string }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  }

  get stepCount(): number {
    return this.steps.length;
  }

  /** Applies one action; returns the terminal line for it, or null. */
  add(action: Action): string | null {
    switch (action.kind) {
      case 'open':
        return this.push({ open: { url: this.relative(action.url) } });
      case 'click':
        return this.push({ click: { element: action.element } });
      case 'fill': {
        const value = action.sensitive ? `\${secret.${camel(action.element)}}` : action.value ?? '';
        const last = this.steps[this.steps.length - 1];
        if (last && 'fill' in last && last.fill.element === action.element) this.steps.pop();
        return this.push({ fill: { element: action.element, value } });
      }
      case 'select':
        if (!action.option.trim()) return this.add({ kind: 'unsupported', what: 'an option with no label' });
        return this.push({ select: { element: action.element, option: action.option } });
      case 'press':
        return this.push({ press: { element: action.element, key: action.key } });
      case 'assert':
        // A cleared text checks that the element is there instead of failing the save.
        return this.push({ expect: action.visible || !(action.contains ?? '').trim() ? { element: action.element, visible: true } : { element: action.element, contains: action.contains } });
      case 'data':
      case 'secret':
        return this.reference(action);
      case 'unsupported': {
        const note = `not recorded yet: ${action.what}`;
        this.notes.push(note);
        return `Note: ${note}`;
      }
    }
  }

  /** Rewrites every reference to an element (used when a save renames it). */
  rename(from: string, to: string): void {
    for (const step of this.steps) {
      const body = step[Object.keys(step)[0]];
      if (body.element === from) body.element = to;
    }
  }

  spec(testCase: string, application: string): RecordedSpec {
    return { spec: 'srckube/v1', testCase, application, steps: JSON.parse(JSON.stringify(this.steps)) };
  }

  private push(step: RecordedStep): string {
    this.steps.push(step);
    return `${this.steps.length}. ${summary(step)}`;
  }

  private relative(url: string): string {
    if (url === this.baseUrl || url.startsWith(`${this.baseUrl}/`) || url.startsWith(`${this.baseUrl}?`)) {
      return `\${env.baseUrl}${url.slice(this.baseUrl.length)}`;
    }
    return url;
  }

  private reference(action: { kind: 'data'; column: string } | { kind: 'secret' }): string {
    let index = -1;
    for (let i = this.steps.length - 1; i >= 0 && index === -1; i -= 1) if ('fill' in this.steps[i]) index = i;
    const fill = index === -1 ? undefined : (this.steps[index].fill as { element: string; value: string });
    if (!fill || fill.value.startsWith('${')) {
      this.notes.push(NO_FILL);
      return `Note: ${NO_FILL}`;
    }
    if (action.kind === 'data') {
      this.samples.push({ column: action.column, value: fill.value });
      fill.value = `\${data.${action.column}}`;
    } else {
      fill.value = `\${secret.${camel(fill.element)}}`;
    }
    return `${index + 1}. ${summary(this.steps[index])}`;
  }
}
