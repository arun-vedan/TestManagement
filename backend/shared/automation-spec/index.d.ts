// Types for @srckube/automation-spec (step spec v1, AM-02).
// Hand-written to match schema.js; the engine (automation/engine) compiles
// against these.

export declare const SPEC_VERSION: 'srckube/v1';
export declare const STEP_KEYWORDS: readonly ['open', 'click', 'fill', 'select', 'press', 'expect', 'apiRequest', 'expectValue', 'expectUrl', 'expectTitle', 'wait', 'capture', 'useGroup'];
export declare const ELEMENT_PATTERN: string;
export declare const REFERENCE_NAMESPACES: readonly ['env', 'data', 'secret', 'vars', 'params'];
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
  | { expect: { element: ElementName; visible: true } }
  | { expect: { element: ElementName; contains: string } }
  | { expect: { element: ElementName; value: string } }
  | { expect: { element: ElementName; attribute: { name: string; equals: string } } }
  | { expect: { element: ElementName; count: number } };
/** AD-06: the page URL and title. */
export interface ExpectUrlStep { expectUrl: { equals: string } | { contains: string } }
export interface ExpectTitleStep { expectTitle: { equals: string } | { contains: string } }
/** AD-07: an explicit wait. */
export interface WaitStep {
  wait: { element: ElementName; until: 'visible' | 'hidden' | 'enabled'; timeoutSeconds?: number } | { seconds: number };
}
/** AD-04: the element's text (or attribute) saved as ${vars.<as>}. */
export interface CaptureStep { capture: { element: ElementName; as: string; attribute?: string } }
/** AD-05: a step group (the automation of shared step SS-n), expanded where the run is queued. */
export interface UseGroupStep { useGroup: { group: string; with?: Array<{ name: string; value: string }> } }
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

export type Step = OpenStep | ClickStep | FillStep | SelectStep | PressStep | ExpectStep | ApiRequestStep | ExpectValueStep | ExpectUrlStep | ExpectTitleStep | WaitStep | CaptureStep | UseGroupStep;

export interface AutomationSpec {
  spec: 'srckube/v1';
  testCase: string;
  application: string;
  steps: Step[];
}

/** AD-05: a step group document. */
export interface StepGroup {
  spec: 'srckube/v1';
  group: string;
  application: string;
  params: string[];
  steps: Step[];
}

export interface ValidationError {
  /** Dotted path such as "steps[2].fill.element"; "" for the whole document; "yaml" for a parse error. */
  path: string;
  message: string;
}

export interface Reference {
  namespace: 'env' | 'data' | 'secret' | 'vars' | 'params';
  name: string;
  raw: string;
}

export declare function validateSpec(spec: unknown): { valid: boolean; errors: ValidationError[] };
export declare function findReferences(value: string): Reference[];
export declare function validateGroup(group: unknown): { valid: boolean; errors: ValidationError[] };
export declare function collectGroups(doc: { steps: Step[] }): string[];
export declare function expandGroups(spec: AutomationSpec, groups: Map<string, Pick<StepGroup, 'application' | 'params' | 'steps'>>): { spec: AutomationSpec; errors: string[] };

/** Parse YAML text. `spec` is null unless the document is valid; YAML errors carry path 'yaml'. */
export declare function parseSpecYaml(text: string): { spec: AutomationSpec | null; errors: ValidationError[] };
/** Canonical YAML: one step per line in flow style. */
export declare function stringifySpecYaml(spec: AutomationSpec): string;
