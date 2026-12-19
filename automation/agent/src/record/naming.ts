// Element names for recorded elements: "Page.Name", both parts matching
// ^[A-Za-z][A-Za-z0-9_]*$ as the object repository requires (OR-01).
import { ElementDescription } from './types';

const MAX_WORDS = 5;

const words = (text: string): string[] => text.split(/[^A-Za-z0-9]+/).filter(Boolean);
const pascal = (list: string[]): string => list.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
const tagName = (tag: string): string => pascal(words(tag)) || 'Element';

// A path segment that is an id rather than a page: digits, or a long hex hash.
const isIdSegment = (s: string) => /^\d+$/.test(s) || /^[0-9a-f]{8,}$/i.test(s);

/** The page part: the last URL path segment that names a page, else "Home". */
export function pageName(url: string): string {
  let segments: string[];
  try {
    segments = new URL(url).pathname.split('/').filter(Boolean);
  } catch {
    return 'Home';
  }
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = decodeURIComponent(segments[i]);
    if (isIdSegment(seg)) continue;
    const name = pascal(words(seg));
    if (name) return /^[0-9]/.test(name) ? `Page${name}` : name;
  }
  return 'Home';
}

/**
 * The name part, from what a person would call the element. An element with
 * a role (a button, a field) goes by its accessible name; one without (a
 * banner, a status line) by its test id or label first, since its text is
 * usually data that changes ("Welcome, ann@example.com").
 */
export function baseName(d: ElementDescription): string {
  const sources = d.role ? [d.name, d.label, d.testId, d.placeholder] : [d.testId, d.label, d.name, d.placeholder];
  for (const source of sources) {
    if (!source) continue;
    const name = pascal(words(source).slice(0, MAX_WORDS));
    if (!name) continue;
    return /^[0-9]/.test(name) ? `${tagName(d.tag)}${name}` : name;
  }
  return tagName(d.tag);
}

/** Hands out "Page.Name" values not yet taken, adding 2, 3 … on a clash. */
export class NameBook {
  private taken: Set<string>;

  constructor(taken: string[]) {
    this.taken = new Set(taken);
  }

  claim(page: string, base: string): string {
    let candidate = `${page}.${base}`;
    for (let n = 2; this.taken.has(candidate); n += 1) candidate = `${page}.${base}${n}`;
    this.taken.add(candidate);
    return candidate;
  }
}

/** "Login.Password" → "loginPassword": the default secret or data column name. */
export function camel(elementName: string): string {
  const joined = elementName.replace('.', '');
  return joined[0].toLowerCase() + joined.slice(1);
}
