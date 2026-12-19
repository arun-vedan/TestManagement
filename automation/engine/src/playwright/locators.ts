import type { Locator as PwLocator, Page } from 'playwright-core';
import { Locator } from '../types';

type AriaRole = Parameters<Page['getByRole']>[0];

/** Maps one srckube locator onto Playwright's equivalent. Role and test id come first in recording (OR-02). */
export function toPlaywright(page: Page, locator: Locator): PwLocator {
  switch (locator.strategy) {
    case 'role':
      return page.getByRole(locator.value as AriaRole, locator.name ? { name: locator.name, exact: true } : undefined);
    case 'testId':
      return page.getByTestId(locator.value);
    case 'label':
      return page.getByLabel(locator.value, { exact: true });
    case 'text':
      return page.getByText(locator.value, { exact: true });
    case 'css':
      return page.locator(locator.value);
    case 'xpath':
      return page.locator(`xpath=${locator.value}`);
  }
}
