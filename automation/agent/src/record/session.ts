// One recording: a headed (or, in tests, headless) Chromium, the in-page
// recorder, and the agent side that names elements, verifies locators and
// builds steps (RC-01 – RC-04).
import { chromium, Browser, BrowserContext, ElementHandle, Frame, Page } from 'playwright-core';
import type { Locator, ResolvedElement } from '@srckube/automation-engine';
import { installRecorder } from './page/recorder';
import { candidates } from './candidates';
import { verifiedLocators, matchExisting, pageChecked, matchByLocator, Uniqueness } from './verify';
import { baseName, camel, NameBook, pageName } from './naming';
import { Recording } from './steps';
import { Action, ElementDescription, Key, NewElement, RecordedSpec } from './types';

const ADDRESS_BAR_QUIET_MS = 1500;
const SEMANTIC = new Set(['role', 'testId', 'label', 'text']);

export interface SessionResult {
  spec: RecordedSpec;
  newElements: NewElement[];
  samples: { column: string; value: string }[];
  notes: string[];
  fragile: string[];
}

export interface SessionOptions {
  testCaseId: string;
  application: string;
  baseUrl: string;
  startUrl?: string;
  existing: ResolvedElement[];
  headless: boolean;
  log: (line: string) => void;
  /** Test seam: waits this long before handling each event, as a busy agent would. */
  eventDelayMs?: number;
  /** RC-01: every line the recorder prints (steps and notes), for the live view in srckube. */
  onLine?: (line: string) => void;
  /**
   * RC-05: runs the test's first steps in the page before recording starts.
   * The page's events are ignored meanwhile, and the recording then starts
   * where the replay left the page, with no initial Open step.
   */
  replay?: (page: Page) => Promise<void>;
}

interface PageEvent {
  kind: string;
  ref?: number;
  doc?: string;
  url?: string;
  unique?: Uniqueness;
  desc?: ElementDescription;
  value?: string;
  sensitive?: boolean;
  option?: string;
  key?: Key;
  visible?: true;
  contains?: string;
  column?: string;
  what?: string;
}

export class RecordingSession {
  readonly done: Promise<void>;
  private finish!: () => void;
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private readonly recording: Recording;
  private readonly names: NameBook;
  private readonly known: ResolvedElement[] = [];
  private readonly created: NewElement[] = [];
  private readonly fragile: string[] = [];
  private paused = false;
  private readonly sensitive = new Set<string>();
  private stopped = false;
  private queue: Promise<void> = Promise.resolve();
  private lastEventAt = 0;
  private navigations = 0;
  private muted = false;

  constructor(private readonly opts: SessionOptions) {
    this.recording = new Recording({ baseUrl: opts.baseUrl });
    this.names = new NameBook(opts.existing.map((e) => e.name));
    this.known = [...opts.existing];
    this.done = new Promise((resolve) => (this.finish = resolve));
  }

  async start(): Promise<Page> {
    // Ctrl+C belongs to the recorder, which saves before it exits; Playwright's
    // own handler would close the browser and exit 130 first.
    this.browser = await chromium.launch({ headless: this.opts.headless, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
    this.browser.on('disconnected', () => this.end());
    // A page's own CSP must not block the toolbar's styles or markup.
    this.context = await this.browser.newContext({ viewport: null, bypassCSP: true });

    await this.context.exposeBinding('__srckubeRecord', (source, event: PageEvent) => {
      if (this.stopped || this.muted || source.page !== this.page) return;
      // A frame only ever reports what it cannot record.
      if (source.frame !== this.page.mainFrame() && event.kind !== 'unsupported') return;
      this.lastEventAt = Date.now();
      return this.enqueue(() => this.onEvent(event, source.frame));
    });
    await this.context.addInitScript(installRecorder);

    const page = await this.context.newPage();
    this.page = page;
    page.on('close', () => this.end());
    page.on('dialog', (dialog) => {
      this.act({ kind: 'unsupported', what: 'dialog' });
      dialog.dismiss().catch(() => undefined);
    });
    this.context.on('page', (other) => {
      if (other !== page) this.act({ kind: 'unsupported', what: 'new tab or window' });
    });
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame() || this.muted) return;
      this.navigations += 1;
      if (this.navigations > 1 && !this.paused && Date.now() - this.lastEventAt > ADDRESS_BAR_QUIET_MS) {
        this.enqueue(async () => this.act({ kind: 'open', url: frame.url() }));
      }
    });
    page.on('domcontentloaded', () => void this.pushToolbar());

    if (this.opts.replay) {
      this.muted = true;
      try {
        await this.opts.replay(page);
        // Fields the replay typed into are still pending in the page; drop them.
        await page.evaluate(() => (window as any).__srckubeDiscard?.()).catch(() => undefined); // eslint-disable-line @typescript-eslint/no-explicit-any
      } finally {
        this.muted = false;
      }
      // Address-bar navigations from here on are recorded as Open steps.
      this.navigations = 1;
      this.lastEventAt = 0;
      await this.pushToolbar();
      return page;
    }
    const startUrl = this.opts.startUrl ?? this.opts.baseUrl;
    this.act({ kind: 'open', url: startUrl });
    await page.goto(startUrl);
    await this.pushToolbar();
    return page;
  }

  async stop(): Promise<void> {
    this.end();
    await this.queue.catch(() => undefined);
    await this.browser?.close().catch(() => undefined);
  }

  result(): SessionResult {
    return {
      spec: this.recording.spec(this.opts.testCaseId, this.opts.application),
      newElements: this.created.map((e) => ({ ...e, locators: [...e.locators] })),
      samples: [...this.recording.samples],
      notes: [...this.recording.notes],
      fragile: [...this.fragile]
    };
  }

  /** The recording, for a save that has to rename an element. */
  get steps(): Recording {
    return this.recording;
  }

  /** No new events; what is already queued is still recorded, then done resolves. */
  private end(): void {
    if (this.stopped) return;
    this.stopped = true;
    void this.queue.finally(() => this.finish());
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const next = this.queue.then(work).catch((err) => {
      const message = (err as Error).message || String(err);
      if (/Execution context was destroyed|Target .*closed|has been closed/i.test(message)) {
        this.note('missed one action while the page was changing');
      } else {
        this.opts.log(`Recorder error: ${message.split('\n')[0]}`);
      }
    });
    this.queue = next;
    return next;
  }

  private note(text: string) {
    this.recording.notes.push(text);
    this.opts.log(`Note: ${text}`);
    this.opts.onLine?.(`Note: ${text}`);
  }

  private act(action: Action): void {
    const line = this.recording.add(action);
    if (line) {
      this.opts.log(line);
      this.opts.onLine?.(line);
    }
    void this.pushToolbar();
  }

  private async pushToolbar(note?: string): Promise<void> {
    const state = { testCaseId: this.opts.testCaseId, steps: this.recording.stepCount, paused: this.paused, note: note ?? this.recording.notes[this.recording.notes.length - 1] ?? '' };
    await this.page?.evaluate((s) => (window as any).__srckubeToolbar?.(s), state).catch(() => undefined); // eslint-disable-line @typescript-eslint/no-explicit-any
  }

  private async onEvent(event: PageEvent, frame: Frame): Promise<void> {
    if (this.opts.eventDelayMs) await new Promise((r) => setTimeout(r, this.opts.eventDelayMs));
    switch (event.kind) {
      case 'stop':
        this.end();
        return;
      case 'pause':
      case 'resume':
        this.paused = event.kind === 'pause';
        this.opts.log(this.paused ? 'Paused' : 'Recording again');
        await this.pushToolbar();
        return;
    }
    if (this.paused) return;
    switch (event.kind) {
      case 'unsupported':
        this.act({ kind: 'unsupported', what: event.what ?? 'action' });
        return;
      case 'secret':
        this.act({ kind: 'secret' });
        return;
      case 'data': {
        const column = (event.column || '').trim() || this.lastFillColumn();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) {
          this.note(`"${column}" is not a usable column name: use letters, digits and _`);
          return;
        }
        this.act({ kind: 'data', column });
        return;
      }
    }
    if (event.ref === undefined || !event.desc) return;
    const element = await this.nameFor(frame, event.ref, event.doc ?? '', event.url ?? this.page!.url(), event.desc, event.unique ?? {});
    if (event.kind === 'fill' && event.sensitive) this.sensitive.add(element);
    switch (event.kind) {
      case 'click':
        this.act({ kind: 'click', element });
        return;
      case 'fill': {
        // Once a secret, always a secret, whatever the field looks like now.
        const sensitive = !!event.sensitive || this.sensitive.has(element);
        this.act({ kind: 'fill', element, value: sensitive ? undefined : event.value ?? '', sensitive });
        return;
      }
      case 'select':
        this.act({ kind: 'select', element, option: event.option ?? '' });
        return;
      case 'press':
        this.act({ kind: 'press', element, key: event.key ?? 'Enter' });
        return;
      case 'assert':
        this.act(event.visible ? { kind: 'assert', element, visible: true } : { kind: 'assert', element, contains: event.contains ?? '' });
        return;
    }
  }

  private lastFillColumn(): string {
    const steps = this.recording.spec('', '').steps;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const fill = steps[i].fill as { element?: string } | undefined;
      if (fill?.element) return camel(fill.element);
    }
    return '';
  }

  /** The touched element, while the page that holds it is still there. */
  private async touched(frame: Frame, ref: number, doc: string): Promise<ElementHandle | null> {
    try {
      const handle = await frame.evaluateHandle(
        ([n, d]) => ((window as any).__srckubeDoc === d ? (window as any).__srckubeEls?.[n] ?? null : null), // eslint-disable-line @typescript-eslint/no-explicit-any
        [ref, doc] as const
      );
      return handle.asElement() as ElementHandle | null;
    } catch {
      return null;
    }
  }

  /**
   * The element's "Page.Name": an existing or already-recorded element, else a
   * new one. Locators are verified with Playwright on the live page; when the
   * page has already gone (its xpath, unique when the event happened, no
   * longer resolves), the page's own checks from that moment are used.
   */
  private async nameFor(frame: Frame, ref: number, doc: string, pageUrl: string, desc: ElementDescription, unique: Uniqueness): Promise<string> {
    const page = this.page!;
    const cands = candidates(desc);
    const el = await this.touched(frame, ref, doc);
    let locators: Locator[] = [];
    if (el) {
      const match = await matchExisting(page, el, this.known);
      if (match) return match.name;
      locators = await verifiedLocators(page, el, cands);
    }
    if (!locators.some((l) => l.strategy === 'xpath') && !(el && locators.length === 4)) {
      locators = pageChecked(cands, unique);
      const match = matchByLocator(locators, this.known);
      if (match) return match.name;
    }
    const name = this.names.claim(pageName(pageUrl), baseName(desc));
    if (locators.length === 0) locators = [{ strategy: 'xpath', value: desc.xpath }];
    if (!locators.some((l) => SEMANTIC.has(l.strategy) || (l.strategy === 'css' && l.value.startsWith('#') && !l.value.includes(' ')))) {
      this.fragile.push(name);
      this.opts.log(`Note: ${name} has only positional locators; give it a test id or a label to make it sturdy`);
    }
    const [pagePart, namePart] = name.split('.');
    this.created.push({ page: pagePart, name: namePart, locators });
    this.known.push({ name, locators });
    return name;
  }
}
