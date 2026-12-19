// Locators are kept only when Playwright, on the live page, resolves them to
// exactly one element and that element is the one the tester touched.
import type { ElementHandle, Page } from 'playwright-core';
import { toPlaywright, Locator, ResolvedElement } from '@srckube/automation-engine';

const CHECK_MS = 1000;

/** The element a locator resolves to when it resolves to exactly one, else null. */
async function single(page: Page, locator: Locator): Promise<ElementHandle | null> {
  const loc = toPlaywright(page, locator);
  if ((await loc.count()) !== 1) return null;
  return loc.elementHandle({ timeout: CHECK_MS });
}

const same = (page: Page, a: ElementHandle, b: ElementHandle) => page.evaluate(([x, y]) => x === y, [a, b] as const);

async function resolvesTo(page: Page, locator: Locator, target: ElementHandle): Promise<boolean> {
  try {
    const found = await single(page, locator);
    return found !== null && (await same(page, found, target));
  } catch {
    return false;
  }
}

export async function verifiedLocators(page: Page, target: ElementHandle, cands: Locator[], max = 4): Promise<Locator[]> {
  const kept: Locator[] = [];
  for (const c of cands) {
    if (kept.length >= max) break;
    if (await resolvesTo(page, c, target)) kept.push(c);
  }
  return kept;
}

/** An element whose first uniquely-resolving locator resolves to the target. */
export async function matchExisting(page: Page, target: ElementHandle, existing: ResolvedElement[]): Promise<ResolvedElement | undefined> {
  for (const element of existing) {
    for (const locator of element.locators) {
      let found: ElementHandle | null = null;
      try {
        found = await single(page, locator);
      } catch {
        found = null;
      }
      if (!found) continue;
      try {
        if (await same(page, found, target)) return element;
      } catch {
        // The touched element's page has gone: nothing on this page is it.
        return undefined;
      }
      break;
    }
  }
  return undefined;
}

export type Uniqueness = Partial<Record<'role' | 'testId' | 'label' | 'text' | 'id' | 'cssPath' | 'xpath', boolean>>;

/** The candidates the page itself found unique when the event happened. */
export function pageChecked(cands: Locator[], unique: Uniqueness, max = 4): Locator[] {
  const ok = (l: Locator) => {
    switch (l.strategy) {
      case 'css':
        return l.value.startsWith('#') && !l.value.includes(' ') ? !!unique.id : !!unique.cssPath;
      default:
        return !!unique[l.strategy];
    }
  };
  return cands.filter(ok).slice(0, max);
}

const sameLocator = (a: Locator, b: Locator) => a.strategy === b.strategy && a.value === b.value && (a.name ?? '') === (b.name ?? '');

/** Without the page: an element that already has one of these locators. */
export function matchByLocator(locators: Locator[], existing: ResolvedElement[]): ResolvedElement | undefined {
  return existing.find((e) => e.locators.some((l) => locators.some((c) => sameLocator(l, c))));
}
