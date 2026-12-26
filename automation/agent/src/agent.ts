// The local agent loop (EX-05): heartbeat, claim a job, run it with the
// engine while reporting each step, complete it, repeat.
//
// Everything that leaves this machine (step reports, the completion, log
// lines) has already been masked by the interpreter: secrets are resolved
// here, from the job's environment (fetched for that job, AM-16) or this
// machine's, and never sent anywhere (GV-02).

import fs from 'fs';
import path from 'path';
import { runSpec, staticElements, RunResult, WebEngine, Locator } from '@srckube/automation-engine';
import { ClaimedJob, Completion, OrchestratorClient, TokenRejectedError } from './client';
import { layeredSecrets } from './secrets';
import { runRecordJob, replayInPage } from './record/job';
import { RecordingSession } from './record/session';

export interface AgentOptions {
  client: OrchestratorClient;
  engineFactory: () => WebEngine;
  secrets: (name: string) => string | undefined;
  outputDir: string;
  headed: boolean;
  /** Exit after one job. */
  once: boolean;
  log: (line: string) => void;
  /** Stops the agent; a job in progress is completed as an error. */
  signal?: AbortSignal;
  backoffMs?: number[];
  claimWaitMs?: number;
  heartbeatMs?: number;
  /** RC-01: how a record job is handled; the real recorder by default (a test seam). */
  runRecord?: (job: ClaimedJob) => Promise<void>;
}

const DEFAULT_BACKOFF = [1000, 2000, 4000, 8000, 16000, 30000];
const STOPPED: Completion['error'] = { kind: 'error', message: 'The agent was stopped' };

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
  });
}

function evidenceOf(result: RunResult): Completion['evidence'] {
  return result.evidence
    .filter((e) => fs.existsSync(e.path))
    .map((e) => ({ kind: 'screenshot' as const, name: path.basename(e.path), contentType: e.contentType, bytes: fs.statSync(e.path).size }));
}

function completionOf(result: RunResult, stopped: boolean): Completion {
  if (stopped) return { status: 'error', error: STOPPED, evidence: evidenceOf(result) };
  // A failure that belongs to no step (unsupported keyword, invalid spec, a
  // browser that would not start, a report that could not be delivered).
  if (result.error) return { status: 'error', error: result.error, evidence: evidenceOf(result) };
  if (result.status === 'failed') {
    const failed = [...result.steps].reverse().find((s) => s.result.status === 'failed');
    return { status: 'failed', ...(failed?.result.error ? { error: failed.result.error } : {}), evidence: evidenceOf(result) };
  }
  return { status: result.status, evidence: evidenceOf(result) };
}

const NO_SECRETS: Completion['error'] = { kind: 'error', message: "Could not fetch the environment's secrets" };

async function completeOrLog(job: ClaimedJob, o: AgentOptions, completion: Completion): Promise<void> {
  try {
    await o.client.complete(job.jobId, completion);
  } catch (err) {
    if (err instanceof TokenRejectedError) throw err;
    o.log(`${job.jobId} could not be completed: ${(err as Error).message}`);
  }
}

async function runJob(job: ClaimedJob, o: AgentOptions): Promise<void> {
  o.log(`${job.jobId} claimed`);
  const started = Date.now();
  // AM-16: a job run against an environment brings that environment's
  // secrets. They live only in this closure. A failed fetch ends the job:
  // falling back to a local value meant for another environment is worse.
  let fetched: Record<string, string> = {};
  if (job.secretNames && job.secretNames.length > 0) {
    try {
      fetched = await o.client.jobSecrets(job.jobId);
    } catch (err) {
      if (err instanceof TokenRejectedError) throw err;
      o.log(`${job.jobId} error: ${NO_SECRETS!.message}`);
      await completeOrLog(job, o, { status: 'error', error: NO_SECRETS, evidence: [] });
      return;
    }
  }
  let stopAsked = false;
  const result = await runSpec(job.spec, {
    engine: o.engineFactory(),
    elements: staticElements(job.elements as Record<string, Locator[]>),
    context: { env: job.env, data: job.data, vars: {}, secrets: layeredSecrets(fetched, o.secrets) },
    // PB-04: the job's own choices win over this agent's --headed default.
    session: {
      browser: job.browser,
      headless: job.headed !== undefined ? !job.headed : !o.headed,
      ...(job.viewport ? { viewport: job.viewport } : {}),
      ...(job.locale ? { locale: job.locale } : {}),
      outputDir: path.join(o.outputDir, job.jobId)
    },
    onStep: async (record) => {
      const { status, durationMs, error } = record.result;
      o.log(`${job.jobId} step ${record.index + 1} ${status} ${durationMs} ms  ${record.summary}${error ? `: ${error.message}` : ''}`);
      const reply = await o.client.reportStep(job.jobId, {
        index: record.index,
        keyword: record.keyword,
        summary: record.summary,
        status,
        durationMs,
        ...(error ? { error } : {})
      });
      if (o.signal?.aborted) {
        stopAsked = true;
        return { cancel: true };
      }
      return reply;
    }
  });
  // The interpreter ignores a cancel on the last step, so a stop asked for
  // then still leaves a finished run: report what actually happened.
  const completion = completionOf(result, stopAsked && result.status === 'cancelled');
  await completeOrLog(job, o, completion);
  o.log(`${job.jobId} ${completion.status} in ${Date.now() - started} ms${completion.error ? `: ${completion.error.message}` : ''}`);
}

// RC-01 / RC-05: the user pressed Record in srckube and picked this runner.
async function recordJob(job: ClaimedJob, o: AgentOptions): Promise<void> {
  o.log(`${job.jobId} claimed: record ${job.testCaseId ?? ''}`);
  await runRecordJob(job, {
    client: o.client,
    createSession: (opts) => new RecordingSession(opts),
    replay: (page, spec, context, elements) => replayInPage(page, spec, context, elements, path.join(o.outputDir, job.jobId)),
    secrets: o.secrets,
    log: o.log
  });
}

/** Runs until stopped (or after one job with `once`). Returns the process exit code. */
export async function runAgent(o: AgentOptions): Promise<number> {
  const backoff = o.backoffMs ?? DEFAULT_BACKOFF;
  const waitMs = o.claimWaitMs ?? 25_000;
  let failures = 0;
  let tokenRejected = false;
  let heartbeatTimer: NodeJS.Timeout | undefined;

  const pause = async (err: unknown) => {
    const delay = backoff[Math.min(failures, backoff.length - 1)];
    failures += 1;
    o.log(`Cannot reach the orchestrator (${(err as Error).message}); retrying in ${Math.round(delay / 100) / 10} s`);
    await sleep(delay, o.signal);
  };

  try {
    // Introduce ourselves, retrying until the server answers.
    for (;;) {
      if (o.signal?.aborted) return 0;
      try {
        const me = await o.client.heartbeat(o.signal);
        o.log(`Connected as ${me.runnerId} (project ${me.projectId})`);
        failures = 0;
        break;
      } catch (err) {
        if (err instanceof TokenRejectedError) throw err;
        if (o.signal?.aborted) return 0;
        await pause(err);
      }
    }

    heartbeatTimer = setInterval(() => {
      o.client.heartbeat().catch((err) => {
        if (err instanceof TokenRejectedError) tokenRejected = true;
      });
    }, o.heartbeatMs ?? 30_000);
    heartbeatTimer.unref();

    for (;;) {
      if (o.signal?.aborted) return 0;
      if (tokenRejected) throw new TokenRejectedError();
      let job: ClaimedJob | null;
      try {
        job = await o.client.claim(waitMs, o.signal);
        failures = 0;
      } catch (err) {
        if (err instanceof TokenRejectedError) throw err;
        if (o.signal?.aborted) return 0;
        await pause(err);
        continue;
      }
      if (!job) continue;
      if (job.kind === 'record') await (o.runRecord ?? ((j: ClaimedJob) => recordJob(j, o)))(job);
      else await runJob(job, o);
      if (o.once) return 0;
    }
  } catch (err) {
    if (err instanceof TokenRejectedError) {
      o.log(err.message);
      return 2;
    }
    throw err;
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  }
}
