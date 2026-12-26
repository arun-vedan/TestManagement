// The recorder in a real (headless) Chromium against the login fixture.
// Playwright drives the page with real input events, exactly as a tester's
// mouse and keyboard would; the toolbar is clicked through its shadow root.

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Page } from 'playwright-core';
import { PlaywrightEngine, runSpec, staticElements, ResolvedElement } from '@srckube/automation-engine';
import { RecordingSession } from '../../src/record/session';
import { startLoginApp, LoginApp } from '../../../engine/fixtures/login-app/server';

jest.setTimeout(120_000);

const PASSWORD = 'pw-123';
const Email: ResolvedElement = { name: 'Login.Email', locators: [{ strategy: 'label', value: 'Email' }] };

let app: LoginApp;
let session: RecordingSession | undefined;
let lines: string[];

beforeAll(async () => {
  app = await startLoginApp({ email: 'ann@example.com', password: PASSWORD });
});
afterAll(async () => {
  await app.close();
});
afterEach(async () => {
  await session?.stop();
  session = undefined;
});

async function record(startPath: string, existing: ResolvedElement[] = []): Promise<Page> {
  lines = [];
  session = new RecordingSession({
    testCaseId: 'TC-7',
    application: 'login-fixture',
    baseUrl: app.url,
    startUrl: `${app.url}${startPath}`,
    existing,
    headless: true,
    log: (line) => void lines.push(line)
  });
  return session.start();
}

const toolbar = (page: Page, action: string) => page.click(`#srckube-recorder [data-action=${action}]`);
const steps = () => session!.result().spec.steps;
async function stepsReach(n: number) {
  for (let i = 0; i < 100 && steps().length < n; i += 1) await new Promise((r) => setTimeout(r, 50));
  expect(steps()).toHaveLength(n);
}

async function replay(spec: unknown, elements: ResolvedElement[], secrets: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-rec-'));
  try {
    const byName = Object.fromEntries(elements.map((e) => [e.name, e.locators]));
    return await runSpec(spec, {
      engine: new PlaywrightEngine(),
      elements: staticElements(byName),
      context: { env: { baseUrl: app.url }, data: {}, vars: {}, secrets: (n) => secrets[n] },
      session: { browser: 'chromium', headless: true, outputDir: dir }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('RecordingSession (RC-01 – RC-04)', () => {
  test('records a login with a select, a secret and an assertion', async () => {
    const page = await record('/login', [Email]);
    await page.fill('#email', 'ann@example.com');
    await page.fill('#password', PASSWORD);
    await page.selectOption('#remember', { label: '30 days' });
    await page.click('button[type=submit]');
    await page.waitForSelector('[data-testid=banner]');
    await toolbar(page, 'assert');
    await page.click('[data-testid=banner]');
    await toolbar(page, 'contains');
    await stepsReach(6);
    await toolbar(page, 'stop');
    await session!.done;

    const result = session!.result();
    expect(result.spec.steps).toEqual([
      { open: { url: '${env.baseUrl}/login' } },
      { fill: { element: 'Login.Email', value: 'ann@example.com' } },
      { fill: { element: 'Login.Password', value: '${secret.loginPassword}' } },
      { select: { element: 'Login.RememberMeFor', option: '30 days' } },
      { click: { element: 'Login.SignIn' } },
      { expect: { element: 'Home.Banner', contains: 'Welcome, ann@example.com' } }
    ]);
    expect(result.newElements.map((e) => `${e.page}.${e.name}`)).toEqual(['Login.Password', 'Login.RememberMeFor', 'Login.SignIn', 'Home.Banner']);
    expect(result.newElements.map((e) => e.locators[0])).toEqual([
      { strategy: 'label', value: 'Password' },
      { strategy: 'role', value: 'combobox', name: 'Remember me for' },
      { strategy: 'role', value: 'button', name: 'Sign in' },
      { strategy: 'testId', value: 'banner' }
    ]);
    expect(result.newElements.every((e) => e.locators.length <= 4)).toBe(true);
    expect(result.fragile).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
    expect(lines.join('\n')).not.toContain(PASSWORD);

    const elements = [Email, ...result.newElements.map((e) => ({ name: `${e.page}.${e.name}`, locators: e.locators }))];
    const run = await replay(result.spec, elements, { loginPassword: PASSWORD });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe('passed');
  });

  test('Enter on a field records its fill first (no blur)', async () => {
    const page = await record('/login');
    await page.fill('#email', 'ann@example.com');
    await page.fill('#password', PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForSelector('[data-testid=banner]');
    await page.fill('#q', 'shoes');
    await page.press('#q', 'Enter');
    await stepsReach(6);
    expect(steps().slice(4)).toEqual([
      { fill: { element: 'Home.Search', value: 'shoes' } },
      { press: { element: 'Home.Search', key: 'Enter' } }
    ]);
  });

  test('two buttons with one name fall back to a unique locator that replays the right one', async () => {
    const page = await record('/dupes');
    await page.locator('button', { hasText: 'Remove' }).nth(1).click();
    await stepsReach(2);
    await toolbar(page, 'stop');
    await session!.done;
    const [removed] = session!.result().newElements;
    expect(removed.locators.some((l) => l.strategy === 'role' || l.strategy === 'text')).toBe(false);
    const name = `${removed.page}.${removed.name}`;
    const status = { name: 'Dupes.Status', locators: [{ strategy: 'css' as const, value: '#status' }] };
    const spec = session!.result().spec;
    spec.steps.push({ expect: { element: 'Dupes.Status', contains: 'removed 2' } });
    const run = await replay(spec, [{ name, locators: removed.locators }, status]);
    expect(run.status).toBe('passed');
  });

  test('a nameless div keeps only positional locators and is reported fragile', async () => {
    const page = await record('/dupes');
    await page.click('div.tile');
    await stepsReach(2);
    const [tile] = session!.result().newElements;
    expect(tile.locators.every((l) => l.strategy === 'css' || l.strategy === 'xpath')).toBe(true);
    expect(session!.result().fragile).toEqual([`${tile.page}.${tile.name}`]);
  });

  test('closing the browser ends the session with what was recorded', async () => {
    const page = await record('/login');
    await page.fill('#email', 'ann@example.com');
    await stepsReach(2);
    await page.context().browser()!.close();
    await session!.done;
    expect(session!.result().spec.steps).toHaveLength(2);
  });

  test('Data turns the last fill into a column', async () => {
    const page = await record('/login');
    await page.fill('#email', 'ann@example.com');
    await stepsReach(2);
    await toolbar(page, 'data');
    await page.fill('#srckube-recorder [data-field=column]', 'email');
    await toolbar(page, 'ok');
    for (let i = 0; i < 100 && session!.result().samples.length === 0; i += 1) await new Promise((r) => setTimeout(r, 50));
    expect(steps()[1]).toEqual({ fill: { element: 'Login.Email', value: '${data.email}' } });
    expect(session!.result().samples).toEqual([{ column: 'email', value: 'ann@example.com' }]);
  });

  test('pause stops capturing until resume', async () => {
    const page = await record('/dupes');
    await toolbar(page, 'pause');
    await page.click('div.tile');
    await toolbar(page, 'pause');
    await page.locator('button', { hasText: 'Remove' }).first().click();
    await stepsReach(2);
    expect(Object.keys(steps()[1])).toEqual(['click']);
    expect(session!.result().newElements).toHaveLength(1);
    expect(session!.result().newElements[0].name).toMatch(/^Remove/);
  });

  test('a file upload is noted, not recorded', async () => {
    const page = await record('/dupes');
    await page.setInputFiles('#attachment', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
    for (let i = 0; i < 100 && session!.result().notes.length === 0; i += 1) await new Promise((r) => setTimeout(r, 50));
    expect(session!.result().notes).toEqual(['not recorded yet: file upload']);
    expect(steps()).toHaveLength(1);
  });
});

// RC-05: resuming in the middle of a test replays its first steps in the
// recorder's own page, and nothing the replay does is recorded.
describe('RecordingSession replay (RC-05)', () => {
  test('replayed actions are not recorded; what the tester does next is, with no initial Open', async () => {
    lines = [];
    const online: string[] = [];
    const { replayInPage } = await import('../../src/record/job');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-rec-'));
    session = new RecordingSession({
      testCaseId: 'TC-7',
      application: 'login-fixture',
      baseUrl: app.url,
      existing: [Email],
      headless: true,
      log: (line) => void lines.push(line),
      onLine: (line) => void online.push(line),
      replay: async (p) => {
        const outcome = await replayInPage(
          p,
          { spec: 'srckube/v1', testCase: 'TC-7', application: 'login-fixture', steps: [{ open: { url: '${env.baseUrl}/login' } }, { fill: { element: 'Login.Email', value: 'ann@example.com' } }] },
          { env: { baseUrl: app.url }, data: {}, vars: {}, secrets: () => undefined },
          { 'Login.Email': Email.locators },
          dir
        );
        if (!outcome.ok) throw new Error(outcome.message);
      }
    });
    const page = await session.start();
    expect(await page.inputValue('#email')).toBe('ann@example.com');
    await page.fill('#password', PASSWORD);
    await page.click('button[type=submit]');
    await stepsReach(2);
    expect(steps()[0]).toEqual({ fill: { element: 'Login.Password', value: '${secret.loginPassword}' } });
    expect(steps().some((s) => 'open' in s)).toBe(false);
    expect(online[0]).toMatch(/^1\. Fill Login\.Password/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
