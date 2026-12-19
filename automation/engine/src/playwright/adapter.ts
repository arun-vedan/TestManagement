// Playwright adapter (AM-03): open, click, fill, expect (visible, contains).
//
// Failures come back as sentences a manual tester can act on ("Could not find
// Login.SignIn within 10 s"), never as Playwright's call logs. Waiting is
// Playwright's own auto-wait (AD-07); this file adds no sleeps of its own
// except the short poll between text checks in `expect contains`.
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
const TEXT_POLL_MS = 100;
const MAX_QUOTED_TEXT = 200;

const launchers = { chromium, firefox, webkit };

class StepFailure extends Error {
  constructor(public readonly error: StepError) {
    super(error.message);
  }
}

const isTimeout = (err: unknown) => err instanceof errors.TimeoutError;
const isStrictViolation = (err: unknown) => err instanceof Error && err.message.includes('strict mode violation');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function truncate(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_QUOTED_TEXT ? `${flat.slice(0, MAX_QUOTED_TEXT)}…` : flat;
}

export class PlaywrightEngine implements WebEngine {
  readonly id = 'playwright';
  readonly capabilities = new Set(['keyword:open', 'keyword:click', 'keyword:fill', 'keyword:expect', 'screenshot']);

  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private timeoutMs = DEFAULT_TIMEOUT_MS;
  private outputDir = '';
  private screenshots = 0;

  async start(session: SessionConfig): Promise<void> {
    this.timeoutMs = session.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.outputDir = session.outputDir;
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
          await this.act(step.element, 'filled in', (loc) => loc.fill(step.value, { timeout: this.timeoutMs }));
          break;
        case 'expect':
          if (step.visible) await this.expectVisible(step.element);
          else await this.expectContains(step.element, step.contains ?? '');
          break;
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
    await this.page.screenshot({ path: file, fullPage: true });
    return [{ kind: 'screenshot', path: file, contentType: 'image/png' }];
  }

  async stop(): Promise<void> {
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
    try {
      await loc.waitFor({ state: 'visible', timeout: this.timeoutMs });
    } catch (err) {
      if (isStrictViolation(err)) throw await this.strictFailure(element, loc);
      if (!isTimeout(err)) throw err;
      const count = await loc.count().catch(() => 0);
      if (count === 0) throw new StepFailure({ kind: 'element-not-found', message: `Could not find ${element.name} within ${this.seconds()}` });
      throw new StepFailure({ kind: 'assertion', message: `Expected ${element.name} to be visible, but it stayed hidden for ${this.seconds()}` });
    }
  }

  private async expectContains(element: ResolvedElement, expected: string): Promise<void> {
    const loc = this.locate(element);
    const deadline = Date.now() + this.timeoutMs;
    let last: string | undefined;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      try {
        last = await loc.innerText({ timeout: remaining });
        if (last.includes(expected)) return;
      } catch (err) {
        if (isStrictViolation(err)) throw await this.strictFailure(element, loc);
        if (!isTimeout(err)) throw err;
        break;
      }
      await sleep(Math.min(TEXT_POLL_MS, Math.max(0, deadline - Date.now())));
    }
    if (last === undefined) {
      throw new StepFailure({ kind: 'element-not-found', message: `Could not find ${element.name} within ${this.seconds()}` });
    }
    throw new StepFailure({
      kind: 'assertion',
      message: `Expected ${element.name} to contain "${expected}" but it showed "${truncate(last)}"`
    });
  }
}
