// Types for @srckube/automation-spec (step spec v1, AM-02).
// Hand-written to match schema.js; the engine (automation/engine) compiles
// against these.

export declare const SPEC_VERSION: 'srckube/v1';
export declare const STEP_KEYWORDS: readonly ['open', 'click', 'fill', 'select', 'press', 'expect', 'apiRequest', 'expectValue'];
export declare const ELEMENT_PATTERN: string;
export declare const REFERENCE_NAMESPACES: readonly ['env', 'data', 'secret', 'vars'];
export declare const schema: Record<string, unknown>;

export type StepKeyword = (typeof STEP_KEYWORDS)[number];
/** "Page.Element", resolved through the object repository. */
export type ElementName = string;

export interface OpenStep { open: { url: string } }
export interface ClickStep { click: { element: ElementName } }
export interface FillStep { fill: { element: ElementName; value: string } }
export interface SelectStep { select: { element: ElementName; option: string } }
export interface PressStep { press: { element: ElementName; key: 'Enter' | 'Tab' | 'Escape' } }
export type ExpectStep =
  | { expect: { element: ElementName; visible: true; contains?: never } }
  | { expect: { element: ElementName; contains: string; visible?: never } };
export interface ApiRequestStep {
  apiRequest: {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
    url: string;
    auth?: string;
    headers?: Record<string, string>;
    body?: unknown;
    /** variable name -> JSONPath into the response */
    save?: Record<string, string>;
  };
}
export interface ExpectValueStep {
  expectValue: { of: string } & (
    | { equals: unknown }
    | { notEquals: unknown }
    | { greaterThan: number }
    | { lessThan: number }
    | { contains: string }
  );
}

export type Step = OpenStep | ClickStep | FillStep | SelectStep | PressStep | ExpectStep | ApiRequestStep | ExpectValueStep;

export interface AutomationSpec {
  spec: 'srckube/v1';
  testCase: string;
  application: string;
  steps: Step[];
}

export interface ValidationError {
  /** Dotted path such as "steps[2].fill.element"; "" for the whole document; "yaml" for a parse error. */
  path: string;
  message: string;
}

export interface Reference {
  namespace: 'env' | 'data' | 'secret' | 'vars';
  name: string;
  raw: string;
}

export declare function validateSpec(spec: unknown): { valid: boolean; errors: ValidationError[] };
export declare function findReferences(value: string): Reference[];

/** Parse YAML text. `spec` is null unless the document is valid; YAML errors carry path 'yaml'. */
export declare function parseSpecYaml(text: string): { spec: AutomationSpec | null; errors: ValidationError[] };
/** Canonical YAML: one step per line in flow style. */
export declare function stringifySpecYaml(spec: AutomationSpec): string;
