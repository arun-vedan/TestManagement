// The engine contract (AM-03, WE-01). Playwright and, in AM-04, Selenium
// WebDriver both implement WebEngine; the interpreter is the only caller.
// Nothing here names a spec keyword's YAML shape: the interpreter turns spec
// steps into ResolvedSteps, so engines never see references or element names
// they would have to look up themselves.

export type BrowserName = 'chromium' | 'firefox' | 'webkit';

export interface SessionConfig {
  browser: BrowserName;
  headless: boolean;
  viewport?: { width: number; height: number };
  locale?: string;
  /** Per-action timeout. Defaults to 10 000 ms. */
  defaultTimeoutMs?: number;
  /** Where evidence files are written. */
  outputDir: string;
}

export type LocatorStrategy = 'role' | 'testId' | 'label' | 'text' | 'css' | 'xpath';

/** One way of finding an element. For `role`, `value` is the ARIA role and `name` the accessible name. */
export interface Locator {
  strategy: LocatorStrategy;
  value: string;
  name?: string;
}

/** An element as the object repository returns it: its name and its locators, best first (OR-02). */
export interface ResolvedElement {
  name: string;
  locators: Locator[];
}

export type ResolvedStep =
  | { keyword: 'open'; url: string }
  | { keyword: 'click'; element: ResolvedElement }
  | { keyword: 'fill'; element: ResolvedElement; value: string; sensitive: boolean }
  | { keyword: 'select'; element: ResolvedElement; option: string }
  | { keyword: 'press'; element: ResolvedElement; key: 'Enter' | 'Tab' | 'Escape' }
  | { keyword: 'expect'; element: ResolvedElement; visible?: true; contains?: string };

export type StepErrorKind =
  | 'element-not-found'
  | 'assertion'
  | 'timeout'
  | 'navigation'
  | 'unsupported'
  | 'unresolved'
  | 'error';

export interface StepError {
  kind: StepErrorKind;
  /** A sentence a manual tester can read, such as "Could not find Login.SignIn within 10 s". */
  message: string;
}

export interface StepResult {
  status: 'passed' | 'failed';
  durationMs: number;
  error?: StepError;
}

export interface Evidence {
  kind: 'screenshot';
  path: string;
  contentType: 'image/png';
}

export interface WebEngine {
  id: 'playwright' | 'selenium-ie' | string;
  /** Supported keywords as 'keyword:<name>', plus features such as 'screenshot', 'trace', 'network'. */
  capabilities: Set<string>;
  start(session: SessionConfig): Promise<void>;
  /** The element is already resolved to its ranked locators. */
  run(step: ResolvedStep): Promise<StepResult>;
  evidence(onFailure: boolean): Promise<Evidence[]>;
  stop(): Promise<void>;
}
