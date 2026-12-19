// Shared shapes of the recorder (RC-01 – RC-04).
import type { Locator } from '@srckube/automation-engine';

/** What the page tells the agent about the element a tester touched. */
export interface ElementDescription {
  tag: string;
  type?: string;
  role?: string;
  /** Accessible name, trimmed, at most 80 characters. */
  name?: string;
  testId?: string;
  /** Text of the element's <label>, for form fields. */
  label?: string;
  /** Short visible text. */
  text?: string;
  id?: string;
  placeholder?: string;
  cssPath: string;
  xpath: string;
}

export type Key = 'Enter' | 'Tab' | 'Escape';

/** One thing the tester did, with its element already named "Page.Name". */
export type Action =
  | { kind: 'open'; url: string }
  | { kind: 'click'; element: string }
  | { kind: 'fill'; element: string; value?: string; sensitive: boolean }
  | { kind: 'select'; element: string; option: string }
  | { kind: 'press'; element: string; key: Key }
  | { kind: 'assert'; element: string; visible?: true; contains?: string }
  | { kind: 'data'; column: string }
  | { kind: 'secret' }
  | { kind: 'unsupported'; what: string };

/** An element the recording found that the object repository does not have yet. */
export interface NewElement {
  page: string;
  name: string;
  locators: Locator[];
}

export type RecordedStep = Record<string, Record<string, unknown>>;

export interface RecordedSpec {
  spec: 'srckube/v1';
  testCase: string;
  application: string;
  steps: RecordedStep[];
}
