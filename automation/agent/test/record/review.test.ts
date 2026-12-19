// Fixes from the whole-branch review: each test reproduces one finding.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import type { Page } from 'playwright-core';
import { PlaywrightEngine, runSpec, staticElements, ResolvedElement } from '@srckube/automation-engine';
import { RecordingSession } from '../../src/record/session';
import { startLoginApp, LoginApp } from '../../../engine/fixtures/login-app/server';

jest.setTimeout(120_000);

const PASSWORD = 'pw-123';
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

// Elements that resolve to nothing on these pages: they only make every
// check slower, the way a real object repository does.
const filler = (n: number): ResolvedElement[] =>
  Array.from({ length: n }, (_, i) => ({ name: `Other.Thing${i}`, locators: [{ strategy: 'role', value: 'button', name: `Thing ${i}` }, { strategy: 'label', value: `Thing ${i}` }] }));

async function record(startPath: string, existing: ResolvedElement[] = [], eventDelayMs = 0): Promise<Page> {
  lines = [];
  session = new RecordingSession({ testCaseId: 'TC-7', application: 'fx', baseUrl: app.url, startUrl: `${app.url}${startPath}`, existing, headless: true, log: (l) => void lines.push(l), eventDelayMs });
  return session.start();
}
const steps = () => session!.result().spec.steps;
async function settle(until: () => boolean) {
  for (let i = 0; i < 200 && !until(); i += 1) await new Promise((r) => setTimeout(r, 50));
}
async function replay(spec: unknown, elements: ResolvedElement[], secrets: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-rev-'));
  try {
    return await runSpec(spec, {
      engine: new PlaywrightEngine(),
      elements: staticElements(Object.fromEntries(elements.map((e) => [e.name, e.locators]))),
      context: { env: { baseUrl: app.url }, data: {}, vars: {}, secrets: (n) => secrets[n] },
      session: { browser: 'chromium', headless: true, outputDir: dir }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const created = () => session!.result().newElements.map((e) => ({ name: `${e.page}.${e.name}`, locators: e.locators }));

describe('review fixes', () => {
  test('a password stays a secret after a show-password toggle (Critical 1)', async () => {
    const page = await record('/pw');
    await page.fill('#pw', 'hunter2');
    await page.click('#show');
    await page.fill('#pw', 'hunter2!');
    await page.click('#show');
    await settle(() => steps().length >= 4);
    const text = JSON.stringify(session!.result()) + lines.join('\n');
    expect(text).not.toContain('hunter2');
    for (const s of steps()) if ('fill' in s) expect(s.fill.value).toBe('${secret.pwPassword}');
  });

  test('typing inside an iframe is noted, never pinned to a main-page element (Critical 2)', async () => {
    const page = await record('/frame');
    await page.click('text=Main button');
    await page.frameLocator('iframe').locator('#inner').fill('secretish');
    await page.frameLocator('iframe').locator('#inner').press('Tab');
    await settle(() => session!.result().notes.length > 0);
    await new Promise((r) => setTimeout(r, 500));
    expect(JSON.stringify(steps())).not.toContain('secretish');
    expect(steps().filter((s) => 'fill' in s)).toEqual([]);
    expect(session!.result().notes).toContain('not recorded yet: action inside a frame');
  });

  test('a click is never resolved against the next page’s element of the same number (Critical 2)', async () => {
    const removeSecond: ResolvedElement = { name: 'Dupes.RemoveSecond', locators: [{ strategy: 'css', value: 'body > button:nth-of-type(2)' }] };
    const page = await record('/nav', [removeSecond], 1500);
    await page.click('text=Go to dupes');
    await page.waitForURL('**/dupes');
    await page.locator('button', { hasText: 'Remove' }).nth(1).click();
    await settle(() => steps().length >= 3);
    expect(steps()[1]).toEqual({ click: { element: 'Nav.GoToDupes' } });
    expect(steps()[2]).toEqual({ click: { element: 'Dupes.RemoveSecond' } });
    const link = session!.result().newElements.find((e) => e.page === 'Nav');
    expect(link!.locators[0]).toEqual({ strategy: 'role', value: 'link', name: 'Go to dupes' });
  });

  test('Enter that submits a form is one press, not a press and a click, and replays (Critical 3)', async () => {
    const page = await record('/login');
    await page.fill('#email', 'ann@example.com');
    await page.fill('#password', PASSWORD);
    await page.press('#password', 'Enter');
    await page.waitForSelector('[data-testid=banner]');
    await settle(() => steps().length >= 4);
    await new Promise((r) => setTimeout(r, 300));
    expect(steps().map((s) => Object.keys(s)[0])).toEqual(['open', 'fill', 'fill', 'press']);
    const run = await replay(session!.result().spec, created(), { loginPassword: PASSWORD });
    expect(run.status).toBe('passed');
  });

  test('an uppercase-styled submit button gets a locator that resolves (Critical 4)', async () => {
    const page = await record('/upper');
    await page.click('button');
    await page.waitForURL('**/dupes**');
    await settle(() => steps().length >= 2);
    const [button] = session!.result().newElements;
    expect(button.name).toBe('GoOn');
    const run = await replay({ ...session!.result().spec, steps: [{ open: { url: '${env.baseUrl}/upper' } }, steps()[1]] }, created());
    expect(run.error).toBeUndefined();
  });

  test('typing then submitting with a busy repository keeps every action (Important 5)', async () => {
    const page = await record('/login', [], 300);
    await page.fill('#email', 'ann@example.com');
    await page.fill('#password', PASSWORD);
    await page.click('button[type=submit]');
    await page.waitForSelector('[data-testid=banner]');
    await settle(() => steps().length >= 4);
    expect(steps().map((s) => Object.keys(s)[0])).toEqual(['open', 'fill', 'fill', 'click']);
  });

  test('closing the window keeps the actions still being processed (Important 6)', async () => {
    const page = await record('/login', [], 300);
    await page.fill('#email', 'ann@example.com');
    await page.click('button[type=submit]');
    await page.context().browser()!.close();
    await session!.done;
    expect(steps().map((s) => Object.keys(s)[0])).toEqual(['open', 'fill', 'click']);
  });

  test('the toolbar works on a page with a strict CSP (Important 8)', async () => {
    const page = await record('/csp');
    const stop = page.locator('#srckube-recorder [data-action=stop]');
    await stop.waitFor({ timeout: 5000 });
    const box = await stop.boundingBox();
    expect(box!.y).toBeLessThan(150);
    await stop.click();
    await session!.done;
  });

  test('a date field and a rich-text editor are noted, not silently dropped (Important 9)', async () => {
    const page = await record('/dupes');
    await page.fill('input[type=date]', '2026-12-24');
    await page.click('[contenteditable]');
    await page.keyboard.type('hello');
    await settle(() => session!.result().notes.length >= 2);
    expect(session!.result().notes).toEqual(expect.arrayContaining(['not recorded yet: date field', 'not recorded yet: rich-text editor']));
  });

  test('a repository of 400 elements does not hold up capture (Important 10)', async () => {
    const page = await record('/dupes', filler(400));
    const started = Date.now();
    await page.click('div.tile');
    await settle(() => steps().length >= 2);
    expect(steps()).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(2500);
  });
});

describe('Ctrl+C (Important 7)', () => {
  test('SIGINT reaches the recorder instead of Playwright exiting with 130', async () => {
    const script = path.join(__dirname, 'sigint-child.ts');
    const child = spawn(process.execPath, [require.resolve('ts-node/dist/bin.js'), '--transpile-only', script, app.url], { cwd: path.join(__dirname, '..', '..') });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (out.includes('READY')) {
          clearInterval(t);
          resolve();
        }
      }, 50);
    });
    child.kill('SIGINT');
    const code = await new Promise<number | null>((r) => child.on('exit', r));
    expect(out).toContain('STOPPED steps=1');
    expect(code).toBe(0);
  });
});
