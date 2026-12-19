// Locator candidates for a touched element, best first (OR-02). Candidates
// are guesses: the session keeps only those Playwright verifies on the page.
import type { Locator } from '@srckube/automation-engine';
import { ElementDescription } from './types';

const MAX_TEXT = 50;
const FORM_FIELDS = new Set(['input', 'select', 'textarea']);

// Ids a framework or build generated, which change between releases.
const generatedId = (id: string) => /\d{3,}/.test(id) || /^[0-9a-f]{8,}$/i.test(id) || /^\d/.test(id) || /[^A-Za-z0-9_-]/.test(id);

export function candidates(d: ElementDescription): Locator[] {
  const list: Locator[] = [];
  if (d.role && d.name) list.push({ strategy: 'role', value: d.role, name: d.name });
  if (d.testId) list.push({ strategy: 'testId', value: d.testId });
  if (d.label) list.push({ strategy: 'label', value: d.label });
  if (d.text && d.text.length < MAX_TEXT && !FORM_FIELDS.has(d.tag)) list.push({ strategy: 'text', value: d.text });
  list.push({ strategy: 'css', value: d.id && !generatedId(d.id) ? `#${d.id}` : d.cssPath });
  list.push({ strategy: 'xpath', value: d.xpath });
  return list;
}
