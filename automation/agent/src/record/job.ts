// A record job from srckube (RC-01, RC-05). The user pressed Record on a test
// case and picked this runner. Open a headed browser on the base URL, replay
// the test's first insertAfter steps when resuming, record, send each new line
// for the live view, and hand back the recording. srckube reviews and saves it
// with the user's own token: this runner never holds a user credential.
//
// Secret values typed while recording never leave this machine: the recorder
// turns them into ${secret.name} references (GV-02).
import type { Page } from 'playwright-core';
import { PlaywrightEngine, runSpec, staticElements, Locator, ResolvedElement } from '@srckube/automation-engine';
import type { ClaimedJob, Completion } from '../client';
import { layeredSecrets } from '../secrets';
import type { SessionOptions, SessionResult } from './session';

type Step = Record<string, unknown>;
type Context = { env: Record<string, string>; data: Record<string, string>; vars: Record<string, string>; secrets: (name: string) => string | undefined };

export interface RecordJobSession {
  readonly done: Promise<void>;
  start(): Promise<Page>;
  stop(): Promise<void>;
  result(): SessionResult;
}

export interface RecordJobDeps {
  client: {
    recordingProgress(jobId: string, lines: string[]): Promise<{ stop: boolean; cancel: boolean }>;
    complete(jobId: string, completion: Completion): Promise<void>;
    jobSecrets(jobId: string): Promise<Record<string, string>>;
  };
  createSession: (opts: SessionOptions) => RecordJobSession;
  /** Runs the steps in the page; a failure names the step. */
  replay: (page: Page, spec: unknown, context: Context, elements: Record<string, Locator[]>) => Promise<{ ok: true } | { ok: false; message: string }>;
  secrets: (name: string) => string | undefined;
  log: (line: string) => void;
  outputDir?: string;
  /** How often new lines go to srckube, and the job is kept alive. */
  flushMs?: number;
  /** Review I2: no recorder activity for this long ends the recording (default 15 min). */
  idleMs?: number;
  /** Review I2: a recording never runs longer than this (default 60 min). */
  maxMs?: number;
}

const IDLE_MS = 15 * 60 * 1000;
const MAX_MS = 60 * 60 * 1000;

class ReplayFailed extends Error {}

/** The replay used for real: the engine attached to the recorder's own page. */
export async function replayInPage(page: Page, spec: unknown, context: Context, elements: Record<string, Locator[]>, outputDir: string) {
  const engine = new PlaywrightEngine();
  engine.attach(page);
  const result = await runSpec(spec, { engine, elements: staticElements(elements), context, session: { browser: 'chromium', headless: false, outputDir } });
  if (result.error) return { ok: false as const, message: `The steps before the recording could not be replayed: ${result.error.message}` };
  const failed = result.steps.find((s) => s.result.status === 'failed');
  if (failed) return { ok: false as const, message: `Step ${failed.index + 1} could not be replayed: ${failed.result.error?.message ?? 'it failed'}` };
  return { ok: true as const };
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');

export async function runRecordJob(job: ClaimedJob, deps: RecordJobDeps): Promise<void> {
  if (!job.record) {
    await deps.client
      .complete(job.jobId, { status: 'error', error: { kind: 'error', message: 'The server sent a record job without its record settings' }, evidence: [] })
      .catch((err) => deps.log(`${job.jobId} could not be completed: ${(err as Error).message}`));
    return;
  }
  const record = job.record;
  const spec = job.spec as { spec: string; testCase: string; application: string; steps: Step[] };
  const prefix = spec.steps.slice(0, record.insertAfter);
  const suffix = spec.steps.slice(record.insertAfter);
  const existing: ResolvedElement[] = Object.entries(job.elements).map(([name, locators]) => ({ name, locators: locators as Locator[] }));
  const complete = (c: Completion) => deps.client.complete(job.jobId, c).catch((err) => deps.log(`${job.jobId} could not be completed: ${(err as Error).message}`));

  let fetched: Record<string, string> = {};
  if (prefix.length > 0 && job.secretNames && job.secretNames.length > 0) {
    try {
      fetched = await deps.client.jobSecrets(job.jobId);
    } catch (err) {
      await complete({ status: 'error', error: { kind: 'error', message: "Could not fetch the environment's secrets" }, evidence: [] });
      return;
    }
  }
  const context: Context = { env: job.env, data: job.data, vars: {}, secrets: layeredSecrets(fetched, deps.secrets) };

  const pending: string[] = [];
  let lastActivity = Date.now();
  const session = deps.createSession({
    testCaseId: job.testCaseId ?? spec.testCase,
    application: record.application,
    baseUrl: record.url,
    existing,
    headless: false,
    log: (line) => deps.log(`${job.jobId} ${line}`),
    onLine: (line) => {
      pending.push(line);
      lastActivity = Date.now();
    },
    ...(prefix.length > 0
      ? {
          replay: async (page: Page) => {
            // AD-05: when the steps used groups, the server sends them expanded.
            const replaySteps = (record.replaySteps as Step[] | undefined) ?? prefix;
            const outcome = await deps.replay(page, { ...spec, steps: replaySteps }, context, job.elements as Record<string, Locator[]>);
            if (!outcome.ok) throw new ReplayFailed(outcome.message);
          }
        }
      : {})
  });

  let cancelled = false;
  let flushing = Promise.resolve();
  const flush = () => {
    flushing = flushing.then(async () => {
      const lines = pending.splice(0, 50);
      try {
        const reply = await deps.client.recordingProgress(job.jobId, lines);
        if (reply.cancel) cancelled = true;
        if (reply.stop || reply.cancel) void session.stop();
      } catch (err) {
        pending.unshift(...lines);
        deps.log(`${job.jobId} could not send progress: ${(err as Error).message}`);
      }
    });
    return flushing;
  };
  // Started before the replay (review #8), so Stop and Discard reach a long one.
  const startedAt = Date.now();
  const idleMs = deps.idleMs ?? IDLE_MS;
  const maxMs = deps.maxMs ?? MAX_MS;
  const timer = setInterval(() => {
    void flush();
    // Review I2: an abandoned recording must not hold this runner forever.
    const now = Date.now();
    if (now - lastActivity > idleMs || now - startedAt > maxMs) {
      deps.log(`${job.jobId} ${now - startedAt > maxMs ? 'reached the longest a recording may run' : 'had no activity for a while'}: ending it with what was recorded`);
      void session.stop();
    }
  }, Math.min(deps.flushMs ?? 1000, idleMs, maxMs));

  deps.log(`${job.jobId} recording ${job.testCaseId} on ${record.url}${prefix.length ? ` after step ${prefix.length}` : ''}`);
  try {
    await session.start();
  } catch (err) {
    clearInterval(timer);
    await session.stop();
    await flushing;
    // Discard during the replay closes the browser under it: that is a cancel, not a failure.
    if (cancelled) {
      await complete({ status: 'cancelled', evidence: [] });
      return;
    }
    const message = err instanceof ReplayFailed ? err.message : `The recorder could not start: ${(err as Error).message.split('\n')[0]}`;
    await complete({ status: 'error', error: { kind: 'error', message }, evidence: [] });
    return;
  }
  lastActivity = Date.now();

  try {
    await session.done;
  } finally {
    clearInterval(timer);
  }
  await session.stop();
  await flush();

  if (cancelled) {
    await complete({ status: 'cancelled', evidence: [] });
    deps.log(`${job.jobId} recording discarded`);
    return;
  }
  const result = session.result();
  const recorded = result.spec.steps as Step[];
  if (recorded.length === 0 && prefix.length + suffix.length === 0) {
    await complete({ status: 'error', error: { kind: 'error', message: 'Nothing was recorded' }, evidence: [] });
    return;
  }
  const merged = { ...result.spec, testCase: job.testCaseId ?? spec.testCase, application: record.application, steps: [...prefix, ...recorded, ...suffix] };
  await complete({
    status: 'passed',
    evidence: [],
    recordingBase64: encode({ spec: merged, newElements: result.newElements, samples: result.samples, notes: result.notes, fragile: result.fragile })
  });
  deps.log(`${job.jobId} recorded ${recorded.length} steps`);
}
