import { Locator, ResolvedElement } from './types';

/** Looks up an element by its "Page.Element" name. objectRepo will implement this (AM-11). */
export interface ElementResolver {
  resolve(name: string): ResolvedElement | undefined;
}

/** A fixed map of element names to ranked locators: the Phase 0 stand-in for objectRepo. */
export function staticElements(map: Record<string, Locator[]>): ElementResolver {
  return {
    resolve(name) {
      const locators = Object.prototype.hasOwnProperty.call(map, name) ? map[name] : undefined;
      return locators && locators.length > 0 ? { name, locators } : undefined;
    }
  };
}
