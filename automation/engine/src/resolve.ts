// Value resolution (AD-04): ${env.*}, ${data.*}, ${secret.*}, ${vars.*}.
// The spec package validates the syntax; this resolves values at run time.
// A value that contains any secret is sensitive as a whole, so callers
// mask all of it, not just the part that came from the secret.

export interface ResolutionContext {
  env: Record<string, string>;
  /** The current dataset row (PB-06). Column names may contain dots. */
  data: Record<string, string>;
  /** Values captured by earlier steps (AP-04). */
  vars: Record<string, string>;
  /** Resolved on the runner at run time; never stored in the spec (GV-02). */
  secrets: (name: string) => string | undefined;
}

export class UnresolvedReferenceError extends Error {
  constructor(public readonly reference: string) {
    super(`No value for ${reference}`);
    this.name = 'UnresolvedReferenceError';
  }
}

function lookup(namespace: string, name: string, ctx: ResolutionContext): string | undefined {
  switch (namespace) {
    case 'env':
      return Object.prototype.hasOwnProperty.call(ctx.env, name) ? ctx.env[name] : undefined;
    case 'data':
      return Object.prototype.hasOwnProperty.call(ctx.data, name) ? ctx.data[name] : undefined;
    case 'vars':
      return Object.prototype.hasOwnProperty.call(ctx.vars, name) ? ctx.vars[name] : undefined;
    case 'secret':
      return ctx.secrets(name);
    default:
      return undefined;
  }
}

export interface ResolvedValue {
  value: string;
  sensitive: boolean;
  /** Every raw secret used, so callers can mask each one on its own as well as the whole value. */
  secrets?: string[];
}

export function resolveValue(template: string, ctx: ResolutionContext): ResolvedValue {
  let out = '';
  const secrets: string[] = [];
  let i = 0;
  while (i < template.length) {
    if (template.startsWith('$${', i)) {
      out += '${';
      i += 3;
      continue;
    }
    if (template.startsWith('${', i)) {
      const end = template.indexOf('}', i + 2);
      if (end !== -1) {
        const inner = template.slice(i + 2, end);
        const dot = inner.indexOf('.');
        const namespace = dot === -1 ? inner : inner.slice(0, dot);
        const name = dot === -1 ? '' : inner.slice(dot + 1);
        const value = lookup(namespace, name, ctx);
        if (value === undefined) throw new UnresolvedReferenceError(inner);
        if (namespace === 'secret') secrets.push(value);
        out += value;
        i = end + 1;
        continue;
      }
    }
    out += template[i];
    i += 1;
  }
  return secrets.length > 0 ? { value: out, sensitive: true, secrets } : { value: out, sensitive: false };
}
