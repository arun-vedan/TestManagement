import { chromium, Browser } from 'playwright-core';
import { matchExisting, verifiedLocators } from '../../src/record/verify';
import { startLoginApp, LoginApp } from '../../../engine/fixtures/login-app/server';

jest.setTimeout(60_000);
let app: LoginApp;
let browser: Browser;
beforeAll(async () => {
  app = await startLoginApp({ email: 'a@b.c', password: 'x' });
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  await app.close();
});

describe('verify when the page has moved on (review: Important 5)', () => {
  test('a touched element from a page that navigated away matches nothing, instead of throwing', async () => {
    const page = await browser.newPage();
    await page.goto(`${app.url}/dupes`);
    const stale = (await page.$('button'))!;
    await page.goto(`${app.url}/nav`);
    const existing = [{ name: 'Nav.Link', locators: [{ strategy: 'role' as const, value: 'link', name: 'Go to dupes' }] }];
    await expect(matchExisting(page, stale, existing)).resolves.toBeUndefined();
    await expect(verifiedLocators(page, stale, existing[0].locators)).resolves.toEqual([]);
    await page.close();
  });
});
