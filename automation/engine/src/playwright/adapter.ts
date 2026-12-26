// Playwright adapter (AM-03): open, click, fill, select, press, expect (visible,
// contains, and since Phase 1 value, attribute, count), expectUrl, expectTitle,
// wait and capture.
//
// Failures come back as sentences a manual tester can act on ("Could not find
// Login.SignIn within 10 s"), never as Playwright's call logs. Waiting is
// Playwright's own auto-wait (AD-07) for actions; `expect` waits in the page
// for DOM changes instead (see settle), to stay inside the overhead target.
//
// Phase 0 acts on an element's FIRST locator only. Trying the others when it
// fails is locator healing (PB-05), which is Phase 2 and must be reported
// and approved, so it is not done quietly here.

import fs from 'fs';
import path from 'path';
import { chromium, firefox, webkit, errors, Browser, BrowserContext, Page, Locator as PwLocator } from 'playwright-core';
import { Evidence, ResolvedElement, ResolvedStep, SessionConfig, StepError, StepResult, WebEngine } from '../types';
import { toPlaywright } from './locators';

const DEFAULT_TIMEOUT_MS = 10_000;
const CHANGE_CAP_MS = 100;
const MAX_QUOTED_TEXT = 200;

const launchers = { chromium, firefox, webkit };

// In-page helpers for settle(). One MutationObserver per document counts
// changes; a new document (after navigation) starts again without one.
type ChangeWindow = Window & { __srkChanges?: { count: number; waiters: Array<() => void> } };

function changeCounter(): number {
  const w = window as ChangeWindow;
  if (!w.__srkChanges) {
    const state = { count: 0, waiters: [] as Array<() => void> };
    w.__srkChanges = state;
    new MutationObserver(() => {
      state.count += 1;
      for (const wake of state.waiters.splice(0)) wake();
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  }
  return w.__srkChanges.count;
}

function waitForChange({ seen, capMs }: { seen: number; capMs: number }): Promise<void> {
  const state = (window as ChangeWindow).__srkChanges;
  // No counter, or a different one than was read: the document changed under us.
  if (!state || seen < 0 || state.count !== seen) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, capMs);
    state.waiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}


class StepFailure extends Error {
  constructor(public readonly error: StepError) {
    super(error.message);
  }
}

const isTimeout = (err: unknown) => err instanceof errors.TimeoutError;
const isStrictViolation = (err: unknown) => err instanceof Error && err.message.includes('strict mode violation');
// The page navigated while a check or wait ran in it; a closed browser is not this.
const isNavigating = (err: unknown) => err instanceof Error && /Execution context was destroyed|because of a navigation/i.test(err.message);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function truncate(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_QUOTED_TEXT ? `${flat.slice(0, MAX_QUOTED_TEXT)}…` : flat;
}

export class PlaywrightEngine implements WebEngine {
  readonly id = 'playwright';
  readonly capabilities = new Set([
    'keyword:open',
    'keyword:click',
    'keyword:fill',
    'keyword:select',
    'keyword:press',
    'keyword:expect',
    // Phase 1 editor depth (AD-04, AD-06, AD-07).
    'keyword:expectUrl',
    'keyword:expectTitle',
    'keyword:wait',
    'keyword:capture',
    'screenshot'
  ]);

  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private timeoutMs = DEFAULT_TIMEOUT_MS;
  private outputDir = '';
  private screenshots = 0;
  /** Fields that were given a secret; covered in every screenshot (GV-02). */
  private secretFields: PwLocator[] = [];

  /** A page this engine runs on but does not own (RC-05: the recorder's own page). */
  private attached?: Page;

  /** Run on this page instead of launching a browser; stop() then leaves it open. */
  attach(page: Page): void {
    this.attached = page;
  }

  async start(session: SessionConfig): Promise<void> {
    this.timeoutMs = session.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.outputDir = session.outputDir;
    this.secretFields = [];
    if (this.attached) {
      this.page = this.attached;
      this.page.setDefaultTimeout(this.timeoutMs);
      return;
    }
    this.browser = await launchers[session.browser].launch({ headless: session.headless });
    this.context = await this.browser.newContext({ viewport: session.viewport, locale: session.locale });
    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(this.timeoutMs);
  }

  async run(step: ResolvedStep): Promise<StepResult> {
    const started = Date.now();
    try {
      if (!this.page) throw new StepFailure({ kind: 'error', message: 'The browser has not been started' });
      switch (step.keyword) {
        case 'open':
          await this.open(this.page, step.url);
          break;
        case 'click':
          await this.act(step.element, 'clicked', (loc) => loc.click({ timeout: this.timeoutMs }));
          break;
        case 'fill':
          // Remembered before typing, so a fill that fails half-way is still covered.
          if (step.sensitive) this.secretFields.push(this.locate(step.element));
          await this.act(step.element, 'filled in', (loc) => loc.fill(step.value, { timeout: this.timeoutMs }));
          break;
        case 'select':
          await this.act(step.element, 'selected in', async (loc) => {
            await loc.selectOption({ label: step.option }, { timeout: this.timeoutMs });
          });
          break;
        case 'press':
          await this.act(step.element, 'pressed in', (loc) => loc.press(step.key, { timeout: this.timeoutMs }));
          break;
        case 'expect':
          if (step.visible) await this.expectVisible(step.element);
          else if (step.value !== undefined) await this.expectValue(step.element, step.value);
          else if (step.attribute) await this.expectAttribute(step.element, step.attribute.name, step.attribute.equals);
          else if (step.count !== undefined) await this.expectCount(step.element, step.count);
          else await this.expectContains(step.element, step.contains ?? '');
          break;
        case 'expectUrl':
          await this.expectPage('URL', () => (this.page as Page).url(), step.equals, step.contains);
          break;
        case 'expectTitle':
          await this.expectPage('title', () => (this.page as Page).title(), step.equals, step.contains);
          break;
        case 'wait':
          if ('seconds' in step) await sleep(step.seconds * 1000);
          else await this.waitFor(step.element, step.until, step.timeoutSeconds);
          break;
        case 'capture': {
          const captured = await this.capture(step.element, step.attribute);
          return { status: 'passed', durationMs: Date.now() - started, captured };
        }
      }
      return { status: 'passed', durationMs: Date.now() - started };
    } catch (err) {
      const error = err instanceof StepFailure ? err.error : { kind: 'error' as const, message: (err as Error).message.split('\n')[0] };
      return { status: 'failed', durationMs: Date.now() - started, error };
    }
  }

  async evidence(onFailure: boolean): Promise<Evidence[]> {
    if (!onFailure || !this.page) return [];
    fs.mkdirSync(this.outputDir, { recursive: true });
    this.screenshots += 1;
    const file = path.join(this.outputDir, `failure-${this.screenshots}.png`);
    await this.page.screenshot({ path: file, fullPage: true, mask: this.secretFields });
    return [{ kind: 'screenshot', path: file, contentType: 'image/png' }];
  }

  async stop(): Promise<void> {
    if (this.attached) {
      this.page = undefined;
      return;
    }
    const browser = this.browser;
    this.page = undefined;
    this.context = undefined;
    this.browser = undefined;
    if (browser) await browser.close().catch(() => undefined);
  }

  private seconds(): string {
    return `${Math.round(this.timeoutMs / 100) / 10} s`;
  }

  private locate(element: ResolvedElement): PwLocator {
    return toPlaywright(this.page as Page, element.locators[0]);
  }

  /** After an action timed out: was the element missing, ambiguous, or present but unusable? */
  private async explainTimeout(element: ResolvedElement, loc: PwLocator, verb: string): Promise<StepFailure> {
    const count = await loc.count().catch(() => 0);
    if (count === 0) return new StepFailure({ kind: 'element-not-found', message: `Could not find ${element.name} within ${this.seconds()}` });
    if (count > 1) return this.ambiguous(element, count);
    return new StepFailure({
      kind: 'timeout',
      message: `${element.name} was found but could not be ${verb} within ${this.seconds()}; it may be hidden, disabled or covered`
    });
  }

  private ambiguous(element: ResolvedElement, count: number): StepFailure {
    return new StepFailure({ kind: 'element-not-found', message: `${element.name} matches ${count} elements; its locator needs to be more specific` });
  }

  private async strictFailure(element: ResolvedElement, loc: PwLocator): Promise<StepFailure> {
    return this.ambiguous(element, await loc.count().catch(() => 2));
  }

  private async open(page: Page, url: string): Promise<void> {
    let parsed: URL | undefined;
    try {
      parsed = new URL(url);
    } catch {
      parsed = undefined;
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      throw new StepFailure({ kind: 'navigation', message: `Cannot open "${url}": only http and https addresses are allowed` });
    }
    try {
      await page.goto(url, { timeout: this.timeoutMs, waitUntil: 'load' });
    } catch (err) {
      const why = isTimeout(err) ? `it did not load within ${this.seconds()}` : (err as Error).message.split('\n')[0];
      throw new StepFailure({ kind: 'navigation', message: `Could not open ${url}: ${why}` });
    }
  }

  private async act(element: ResolvedElement, verb: string, action: (loc: PwLocator) => Promise<void>): Promise<void> {
    const loc = this.locate(element);
    try {
      await action(loc);
    } catch (err) {
      if (isStrictViolation(err)) throw await this.strictFailure(element, loc);
      if (isTimeout(err)) throw await this.explainTimeout(element, loc, verb);
      throw err;
    }
  }

  private async expectVisible(element: ResolvedElement): Promise<void> {
    const loc = this.locate(element);
    let count = 0;
    const done = await this.settle(async () => {
      count = await loc.count();
      if (count > 1) throw this.ambiguous(element, count);
      return count === 1 && (await loc.isVisible());
    });
    if (done) return;
    if (count === 0) throw new StepFailure({ kind: 'element-not-found', message: `Could not find ${element.name} within ${this.seconds()}` });
    throw new StepFailure({ kind: 'assertion', message: `Expected ${element.name} to be visible, but it stayed hidden for ${this.seconds()}` });
  }

  private async expectContains(element: ResolvedElement, expected: string): Promise<void> {
    const loc = this.locate(element);
    let last: string | undefined;
    const done = await this.settle(async () => {
      const texts = await loc.allInnerTexts();
      if (texts.length > 1) throw this.ambiguous(element, texts.length);
      last = texts[0];
      return last !== undefined && last.includes(expected);
    });
    if (done) return;
    if (last === undefined) {
      throw new StepFailure({ kind: 'element-not-found', message: `Could not find ${element.name} within ${this.seconds()}` });
    }
    throw new StepFailure({
      kind: 'assertion',
      message: `Expected ${element.name} to contain "${expected}" but it showed "${truncate(last)}"`
    });
  }

  // AD-06: one element whose value, attribute or count matches, re-checked as the page changes.
  private async expectValue(element: ResolvedElement, expected: string): Promise<void> {
    const loc = this.locate(element);
    let last: string | undefined;
    const done = await this.settle(async () => {
      const n = await loc.count();
      if (n > 1) throw this.ambiguous(element, n);
      last = n === 1 ? await loc.inputValue() : undefined;
      return last === expected;
    });
    if (done) return;
    if (last === undefined) throw new StepFailure({ kind: 'element-not-found', message: `Could not find ${element.name} within ${this.seconds()}` });
    throw new StepFailure({ kind: 'assertion', message: `Expected ${element.name} to have the value "${expected}", but it has "${truncate(last)}"` });
  }

  private async expectAttribute(element: ResolvedElement, name: string, expected: string): Promise<void> {
    const loc = this.locate(element);
    let found = false;
    let last: string | null = null;
    const done = await this.settle(async () => {
      const n = await loc.count();
      if (n > 1) throw this.ambiguous(element, n);
      found = n === 1;
      last = found ? await loc.getAttribute(name) : null;
      return last === expected;
    });
    if (done) return;
    if (!found) throw new StepFailure({ kind: 'element-not-found', message: `Could not find ${element.name} within ${this.seconds()}` });
    const shown = last === null ? 'it has none' : `it is "${truncate(last)}"`;
    throw new StepFailure({ kind: 'assertion', message: `Expected ${element.name}'s ${name} to be "${expected}", but ${shown}` });
  }

  private async expectCount(element: ResolvedElement, expected: number): Promise<void> {
    const loc = this.locate(element);
    let last = 0;
    const done = await this.settle(async () => {
      last = await loc.count();
      return last === expected;
    });
    if (done) return;
    throw new StepFailure({ kind: 'assertion', message: `Expected ${expected} of ${element.name}, but found ${last}` });
  }

  private async expectPage(what: 'URL' | 'title', read: () => string | Promise<string>, equals?: string, contains?: string): Promise<void> {
    let last = '';
    const done = await this.settle(async () => {
      last = await read();
      return equals !== undefined ? last === equals : last.includes(contains ?? '');
    });
    if (done) return;
    const wanted = equals !== undefined ? `to be "${equals}"` : `to contain "${contains}"`;
    throw new StepFailure({ kind: 'assertion', message: `Expected the page ${what} ${wanted}, but it is "${truncate(last)}"` });
  }

  // AD-07: an explicit wait for one element's state.
  private async waitFor(element: ResolvedElement, until: 'visible' | 'hidden' | 'enabled', timeoutSeconds?: number): Promise<void> {
    const loc = this.locate(element);
    const timeout = timeoutSeconds !== undefined ? timeoutSeconds * 1000 : this.timeoutMs;
    try {
      if (until === 'enabled') {
        const deadline = Date.now() + timeout;
        await loc.waitFor({ state: 'attached', timeout });
        while (!(await loc.isEnabled())) {
          if (Date.now() > deadline) throw new errors.TimeoutError('not enabled');
          await sleep(50);
        }
      } else {
        await loc.waitFor({ state: until, timeout });
      }
    } catch (err) {
      if (isStrictViolation(err)) throw await this.strictFailure(element, loc);
      if (isTimeout(err)) {
        throw new StepFailure({ kind: 'timeout', message: `${element.name} did not become ${until} within ${Math.round(timeout / 100) / 10} s` });
      }
      throw err;
    }
  }

  // AD-04: the element's text (a field's value), or one attribute.
  private async capture(element: ResolvedElement, attribute?: string): Promise<string> {
    const loc = this.locate(element);
    let result = '';
    await this.act(element, 'read', async (l) => {
      await l.waitFor({ state: 'attached', timeout: this.timeoutMs });
      if (attribute) {
        result = (await l.getAttribute(attribute, { timeout: this.timeoutMs })) ?? '';
        return;
      }
      const tag = await l.evaluate((n) => n.tagName);
      result = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) ? await l.inputValue({ timeout: this.timeoutMs }) : (await l.innerText({ timeout: this.timeoutMs })).trim();
    });
    void loc;
    return result;
  }

  /**
   * Re-check `ready` whenever the page changes, until it holds or the step
   * times out. Checks never wait; between checks the page itself waits for
   * the next DOM mutation, so a change is noticed within a round trip
   * instead of on Playwright's retry backoff (up to 500 ms), which broke the
   * 50 ms per-step overhead target. The cap re-checks changes no mutation
   * reports, such as a stylesheet that shows an element.
   */
  private async settle(ready: () => Promise<boolean>): Promise<boolean> {
    const page = this.page as Page;
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      // Read the page's change counter BEFORE checking, so a change that lands
      // during the check makes the wait below return at once instead of being missed.
      const seen = await page.evaluate(changeCounter).catch((err) => {
        if (!isNavigating(err)) throw err;
        return -1;
      });
      try {
        if (await ready()) return true;
      } catch (err) {
        if (err instanceof StepFailure) throw err;
        if (!isNavigating(err)) throw err;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      await page
        .evaluate(waitForChange, { seen, capMs: Math.min(CHANGE_CAP_MS, remaining) })
        // A navigation destroys the page's context mid-wait: check again on the new page.
        .catch((err) => {
          if (!isNavigating(err)) throw err;
          return sleep(10);
        });
    }
  }
}
