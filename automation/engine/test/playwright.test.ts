import fs from 'fs';
import os from 'os';
import path from 'path';
import { PlaywrightEngine } from '../src/playwright/adapter';
import { startLoginApp, LoginApp } from '../fixtures/login-app/server';
import { ResolvedElement, SessionConfig } from '../src/types';

jest.setTimeout(60_000);

const el = (name: string, ...locators: ResolvedElement['locators']): ResolvedElement => ({ name, locators });
const Email = el('Login.Email', { strategy: 'label', value: 'Email' });
const Password = el('Login.Password', { strategy: 'label', value: 'Password' }, { strategy: 'css', value: '#password' });
const SignIn = el('Login.SignIn', { strategy: 'role', value: 'button', name: 'Sign in' });
const Banner = el('Home.Banner', { strategy: 'testId', value: 'banner' });

let app: LoginApp;
let engine: PlaywrightEngine;
let outputDir: string;

const session = (overrides: Partial<SessionConfig> = {}): SessionConfig => ({ browser: 'chromium', headless: true, outputDir, ...overrides });

async function logIn(password = 'pw-123') {
  expect(await engine.run({ keyword: 'open', url: `${app.url}/login` })).toMatchObject({ status: 'passed' });
  expect(await engine.run({ keyword: 'fill', element: Email, value: 'ann@example.com', sensitive: false })).toMatchObject({ status: 'passed' });
  expect(await engine.run({ keyword: 'fill', element: Password, value: password, sensitive: true })).toMatchObject({ status: 'passed' });
  expect(await engine.run({ keyword: 'click', element: SignIn })).toMatchObject({ status: 'passed' });
}

// Fills and submits the login form already open.
async function logInFilled(password = 'pw-123') {
  expect(await engine.run({ keyword: 'fill', element: Email, value: 'ann@example.com', sensitive: false })).toMatchObject({ status: 'passed' });
  expect(await engine.run({ keyword: 'fill', element: Password, value: password, sensitive: true })).toMatchObject({ status: 'passed' });
  expect(await engine.run({ keyword: 'click', element: SignIn })).toMatchObject({ status: 'passed' });
}

beforeAll(async () => {
  app = await startLoginApp({ email: 'ann@example.com', password: 'pw-123' });
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-engine-'));
  engine = new PlaywrightEngine();
});
afterEach(async () => {
  await engine.stop();
  fs.rmSync(outputDir, { recursive: true, force: true });
});

describe('PlaywrightEngine', () => {
  test('declares the web keywords and screenshot, and nothing it cannot do', () => {
    expect([...engine.capabilities].sort()).toEqual([
      'keyword:capture',
      'keyword:click',
      'keyword:expect',
      'keyword:expectTitle',
      'keyword:expectUrl',
      'keyword:fill',
      'keyword:open',
      'keyword:press',
      'keyword:select',
      'keyword:wait',
      'screenshot'
    ]);
    expect(engine.id).toBe('playwright');
  });

  test('select chooses an option by its label (RC-02)', async () => {
    await engine.start(session());
    const Remember = el('Login.RememberMeFor', { strategy: 'label', value: 'Remember me for' });
    expect(await engine.run({ keyword: 'open', url: `${app.url}/login` })).toMatchObject({ status: 'passed' });
    expect(await engine.run({ keyword: 'select', element: Remember, option: '30 days' })).toMatchObject({ status: 'passed' });
    await logInFilled();
    const Remembered = el('Home.Remembered', { strategy: 'testId', value: 'remembered' });
    expect(await engine.run({ keyword: 'expect', element: Remembered, contains: 'Remembered for 30 days' })).toMatchObject({ status: 'passed' });
  });

  test('press Enter in the search box shows results (RC-02)', async () => {
    await engine.start(session());
    await logIn();
    const Search = el('Home.Search', { strategy: 'label', value: 'Search' });
    expect(await engine.run({ keyword: 'fill', element: Search, value: 'shoes', sensitive: false })).toMatchObject({ status: 'passed' });
    expect(await engine.run({ keyword: 'press', element: Search, key: 'Enter' })).toMatchObject({ status: 'passed' });
    const Results = el('Home.Results', { strategy: 'testId', value: 'results' });
    expect(await engine.run({ keyword: 'expect', element: Results, contains: 'Results for shoes' })).toMatchObject({ status: 'passed' });
  });

  test('open, fill, click, expect contains passes', async () => {
    await engine.start(session());
    await logIn();
    const result = await engine.run({ keyword: 'expect', element: Banner, contains: 'Welcome' });
    expect(result).toMatchObject({ status: 'passed' });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  test('expect visible passes after delayed render', async () => {
    await engine.start(session());
    await logIn();
    expect(await engine.run({ keyword: 'expect', element: Banner, visible: true })).toMatchObject({ status: 'passed' });
  });

  test('click on missing element fails as element-not-found with a sentence', async () => {
    await engine.start(session({ defaultTimeoutMs: 1000 }));
    await engine.run({ keyword: 'open', url: `${app.url}/login` });
    const result = await engine.run({ keyword: 'click', element: el('Login.Nope', { strategy: 'testId', value: 'nope' }) });
    expect(result.status).toBe('failed');
    expect(result.error).toEqual({ kind: 'element-not-found', message: 'Could not find Login.Nope within 1 s' });
  });

  test('wrong password: banner never appears, reported as element-not-found', async () => {
    await engine.start(session({ defaultTimeoutMs: 1000 }));
    await logIn('wrong');
    const result = await engine.run({ keyword: 'expect', element: Banner, visible: true });
    expect(result.error).toEqual({ kind: 'element-not-found', message: 'Could not find Home.Banner within 1 s' });
  });

  test('expect contains wrong text fails as assertion and quotes actual text', async () => {
    await engine.start(session({ defaultTimeoutMs: 1500 }));
    await logIn();
    const result = await engine.run({ keyword: 'expect', element: Banner, contains: 'Goodbye' });
    expect(result.status).toBe('failed');
    expect(result.error).toEqual({
      kind: 'assertion',
      message: 'Expected Home.Banner to contain "Goodbye" but it showed "Welcome, ann@example.com"'
    });
  });

  test('a locator matching several elements is reported, not guessed', async () => {
    await engine.start(session({ defaultTimeoutMs: 1000 }));
    await engine.run({ keyword: 'open', url: `${app.url}/login` });
    const result = await engine.run({ keyword: 'click', element: el('Login.AnyInput', { strategy: 'css', value: 'input' }) });
    expect(result.status).toBe('failed');
    expect(result.error!.message).toBe('Login.AnyInput matches 2 elements; its locator needs to be more specific');
  });

  test('open refuses an address that is not http or https', async () => {
    await engine.start(session());
    const result = await engine.run({ keyword: 'open', url: 'file:///etc/passwd' });
    expect(result.error).toEqual({ kind: 'navigation', message: 'Cannot open "file:///etc/passwd": only http and https addresses are allowed' });
  });

  test('failure evidence writes a png', async () => {
    await engine.start(session());
    await engine.run({ keyword: 'open', url: `${app.url}/login` });
    const evidence = await engine.evidence(true);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({ kind: 'screenshot', contentType: 'image/png' });
    expect(path.dirname(evidence[0].path)).toBe(outputDir);
    expect(fs.readFileSync(evidence[0].path).subarray(1, 4).toString()).toBe('PNG');
  });

  // GV-02: a secret typed into a plain text field must not show in failure
  // evidence. Two different secrets give identical screenshots only if the
  // field is covered; the control proves the screenshots can tell them apart.
  async function screenshotAfterFill(value: string, sensitive: boolean): Promise<Buffer> {
    const e = new PlaywrightEngine();
    try {
      await e.start(session());
      await e.run({ keyword: 'open', url: `${app.url}/login` });
      expect(await e.run({ keyword: 'fill', element: Email, value, sensitive })).toMatchObject({ status: 'passed' });
      const [shot] = await e.evidence(true);
      return fs.readFileSync(shot.path);
    } finally {
      await e.stop();
    }
  }

  test('failure screenshots cover fields that were filled with a secret', async () => {
    const a = await screenshotAfterFill('first-secret-AAAA', true);
    const b = await screenshotAfterFill('other-secret-ZZZZ', true);
    expect(a.equals(b)).toBe(true);
  });

  test('failure screenshots show fields filled with ordinary values (control)', async () => {
    const a = await screenshotAfterFill('first-secret-AAAA', false);
    const b = await screenshotAfterFill('other-secret-ZZZZ', false);
    expect(a.equals(b)).toBe(false);
  });

  test('no evidence when the run did not fail, or before start', async () => {
    expect(await engine.evidence(true)).toEqual([]);
    await engine.start(session());
    expect(await engine.evidence(false)).toEqual([]);
  });

  test('stop is safe to call twice and before start', async () => {
    await engine.stop();
    await engine.start(session());
    await engine.stop();
    await engine.stop();
  });
});

// RC-05: the recorder replays a test's first steps in its own page before it
// records, so the engine can run on a page it does not own, and leaves it open.
describe('PlaywrightEngine.attach', () => {
  test('runs steps on the given page, and stop() leaves that page and its browser open', async () => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const attached = new PlaywrightEngine();
      attached.attach(page);
      await attached.start(session());
      expect(await attached.run({ keyword: 'open', url: `${app.url}/login` })).toMatchObject({ status: 'passed' });
      expect(await attached.run({ keyword: 'fill', element: Email, value: 'ann@example.com', sensitive: false })).toMatchObject({ status: 'passed' });
      await attached.stop();
      expect(page.isClosed()).toBe(false);
      expect(browser.isConnected()).toBe(true);
      expect(await page.inputValue('#email').catch(() => page.getByLabel('Email').inputValue())).toBe('ann@example.com');
    } finally {
      await browser.close();
    }
  });
});

// AD-06 / AD-07 / AD-04 (Phase 1 editor depth): the new checks, waits and capture.
describe('PlaywrightEngine editor depth', () => {
  const Go = el('Depth.Go', { strategy: 'role', value: 'button', name: 'Go' });
  const Spinner = el('Depth.Spinner', { strategy: 'css', value: '#spinner' });
  const Next = el('Depth.Next', { strategy: 'css', value: '#next' });
  const Qty = el('Depth.Qty', { strategy: 'label', value: 'Quantity' });
  const Order = el('Depth.Order', { strategy: 'testId', value: 'order' });
  const Remove = el('Dupes.Remove', { strategy: 'role', value: 'button', name: 'Remove' });

  beforeEach(async () => {
    await engine.start(session({ defaultTimeoutMs: 3000 }));
    expect(await engine.run({ keyword: 'open', url: `${app.url}/depth` })).toMatchObject({ status: 'passed' });
  });

  test('expect value, attribute and count pass when right and name what they found when wrong', async () => {
    // The spinner leaves after 400 ms; count it first.
    expect(await engine.run({ keyword: 'expect', element: Spinner, count: 1 })).toMatchObject({ status: 'passed' });
    expect(await engine.run({ keyword: 'expect', element: Qty, value: '2' })).toMatchObject({ status: 'passed' });
    const wrong = await engine.run({ keyword: 'expect', element: Qty, value: '3' });
    expect(wrong).toMatchObject({ status: 'failed', error: { kind: 'assertion', message: 'Expected Depth.Qty to have the value "3", but it has "2"' } });
    expect(await engine.run({ keyword: 'expect', element: Next, attribute: { name: 'data-kind', equals: 'nav' } })).toMatchObject({ status: 'passed' });
    const attr = await engine.run({ keyword: 'expect', element: Next, attribute: { name: 'data-kind', equals: 'x' } });
    expect(attr.error?.message).toBe('Expected Depth.Next\'s data-kind to be "x", but it is "nav"');
    expect(await engine.run({ keyword: 'open', url: `${app.url}/dupes` })).toMatchObject({ status: 'passed' });
    expect(await engine.run({ keyword: 'expect', element: Remove, count: 2 })).toMatchObject({ status: 'passed' });
    const count = await engine.run({ keyword: 'expect', element: Remove, count: 3 });
    expect(count.error?.message).toBe('Expected 3 of Dupes.Remove, but found 2');
    expect(await engine.run({ keyword: 'expect', element: Spinner, count: 0 })).toMatchObject({ status: 'passed' });
  });

  test('expectUrl and expectTitle wait for the page, and say what it was', async () => {
    expect(await engine.run({ keyword: 'click', element: Next })).toMatchObject({ status: 'passed' });
    expect(await engine.run({ keyword: 'expectUrl', contains: '/dupes?from=depth' })).toMatchObject({ status: 'passed' });
    expect(await engine.run({ keyword: 'expectTitle', equals: 'Dupes' })).toMatchObject({ status: 'passed' });
    const url = await engine.run({ keyword: 'expectUrl', equals: `${app.url}/nowhere` });
    expect(url).toMatchObject({ status: 'failed', error: { kind: 'assertion' } });
    expect(url.error?.message).toMatch(/^Expected the page URL to be ".*\/nowhere", but it is ".*\/dupes\?from=depth"$/);
    const title = await engine.run({ keyword: 'expectTitle', contains: 'Cart' });
    expect(title.error?.message).toBe('Expected the page title to contain "Cart", but it is "Dupes"');
  });

  test('wait for enabled and hidden, and for seconds', async () => {
    expect(await engine.run({ keyword: 'wait', element: Go, until: 'enabled' })).toMatchObject({ status: 'passed' });
    expect(await engine.run({ keyword: 'wait', element: Spinner, until: 'hidden' })).toMatchObject({ status: 'passed' });
    const started = Date.now();
    expect(await engine.run({ keyword: 'wait', seconds: 0.3 })).toMatchObject({ status: 'passed' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(280);
    const never = await engine.run({ keyword: 'wait', element: Spinner, until: 'visible', timeoutSeconds: 1 });
    expect(never).toMatchObject({ status: 'failed', error: { kind: 'timeout', message: 'Depth.Spinner did not become visible within 1 s' } });
  });

  test('capture returns the element text, or an attribute', async () => {
    expect(await engine.run({ keyword: 'capture', element: Order, as: 'order' })).toMatchObject({ status: 'passed', captured: 'Order 4711' });
    expect(await engine.run({ keyword: 'capture', element: Next, as: 'href', attribute: 'href' })).toMatchObject({ status: 'passed', captured: '/dupes?from=depth' });
    expect(await engine.run({ keyword: 'capture', element: Qty, as: 'q' })).toMatchObject({ status: 'passed', captured: '2' });
  });
});

// PB-04: the same steps on Firefox and WebKit, with a viewport and a locale.
describe('PlaywrightEngine on every browser', () => {
  test.each(['firefox', 'webkit'] as const)('%s logs in and checks the banner', async (browser) => {
    await engine.start(session({ browser }));
    await logIn();
    expect(await engine.run({ keyword: 'expect', element: Banner, contains: 'Welcome' })).toMatchObject({ status: 'passed' });
  });

  test('the viewport and locale reach the page', async () => {
    await engine.start(session({ viewport: { width: 800, height: 600 }, locale: 'de-DE' }));
    expect(await engine.run({ keyword: 'open', url: `${app.url}/login` })).toMatchObject({ status: 'passed' });
    const page = (engine as unknown as { page: import('playwright-core').Page }).page;
    expect(await page.evaluate(() => [window.innerWidth, navigator.language])).toEqual([800, 'de-DE']);
  });
});
