// HTTP client for the orchestrator's agent routes (EX-05). Outbound only: the
// agent asks for work and reports back; nothing ever connects to it.

import axios, { AxiosInstance } from 'axios';

export interface ClaimedJob {
  jobId: string;
  /** RC-01: 'record' opens the recorder instead of running a test. Absent from older servers: a run. */
  kind?: 'run' | 'record';
  testCaseId?: string;
  /** RC-01 / RC-05: where to record and where the new steps go. */
  record?: { application: string; url: string; insertAfter: number; baseVersion: number; /** AD-05: the steps to replay, groups expanded. */ replaySteps?: unknown[] };
  spec: unknown;
  elements: Record<string, Array<{ strategy: string; value: string; name?: string }>>;
  env: Record<string, string>;
  data: Record<string, string>;
  browser: 'chromium' | 'firefox' | 'webkit';
  /** PB-04: set by the user when queueing; absent means this agent's defaults. */
  headed?: boolean;
  viewport?: { width: number; height: number };
  locale?: string;
  /** AM-16: the job's environment secrets the spec uses; fetch them with jobSecrets. */
  secretNames?: string[];
}

export interface StepReport {
  index: number;
  keyword: string;
  summary: string;
  status: 'passed' | 'failed';
  durationMs: number;
  error?: { kind: string; message: string };
}

export interface Completion {
  status: 'passed' | 'failed' | 'cancelled' | 'error';
  error?: { kind: string; message: string };
  evidence: Array<{ kind: 'screenshot'; name: string; contentType: string; bytes: number }>;
  /** RC-01: a finished recording, base64-encoded JSON, so the server's sanitizers cannot alter it. */
  recordingBase64?: string;
}

export class TokenRejectedError extends Error {
  constructor() {
    super("This runner's token was rejected (deregistered?)");
    this.name = 'TokenRejectedError';
  }
}

export class OrchestratorError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'OrchestratorError';
  }
}

export class OrchestratorClient {
  private http: AxiosInstance;

  constructor(server: string, token: string) {
    this.http = axios.create({
      baseURL: server.replace(/\/+$/, ''),
      headers: { 'X-Runner-Token': token },
      validateStatus: () => true,
      timeout: 15_000
    });
  }

  private async post<T>(url: string, body: unknown, opts: { signal?: AbortSignal; timeout?: number } = {}): Promise<{ status: number; data: T | undefined }> {
    const resp = await this.http.post(url, body, { signal: opts.signal, timeout: opts.timeout });
    if (resp.status === 401) throw new TokenRejectedError();
    if (resp.status >= 400) {
      const message = resp.data && typeof resp.data.error === 'string' ? resp.data.error : `HTTP ${resp.status}`;
      throw new OrchestratorError(resp.status, `${url} answered ${resp.status}: ${message}`);
    }
    return { status: resp.status, data: resp.data ? resp.data.data : undefined };
  }

  async heartbeat(signal?: AbortSignal): Promise<{ runnerId: string; projectId: number; capabilities: string[] }> {
    return (await this.post<any>('/api/v1/agent/heartbeat', {}, { signal })).data;
  }

  /** The next job this runner can run, or null when none arrived within waitMs. */
  async claim(waitMs: number, signal?: AbortSignal): Promise<ClaimedJob | null> {
    // RC-01 / review I1: this agent can record, so it may be handed record jobs.
    const resp = await this.post<ClaimedJob>('/api/v1/agent/jobs/claim', { waitMs, kinds: ['run', 'record'] }, { signal, timeout: waitMs + 15_000 });
    return resp.status === 204 || !resp.data ? null : resp.data;
  }

  async reportStep(jobId: string, step: StepReport): Promise<{ cancel: boolean }> {
    const resp = await this.post<{ cancel: boolean }>(`/api/v1/agent/jobs/${encodeURIComponent(jobId)}/steps`, step);
    return { cancel: Boolean(resp.data && resp.data.cancel) };
  }

  /** AM-16: the values of the job's environment secrets, while this runner runs it. */
  async jobSecrets(jobId: string): Promise<Record<string, string>> {
    const resp = await this.post<{ secrets: Array<{ name: string; value: string }> }>(`/api/v1/agent/jobs/${encodeURIComponent(jobId)}/secrets`, {});
    return Object.fromEntries((resp.data?.secrets || []).map((s) => [s.name, s.value]));
  }

  /** RC-01: the recorder's new step lines; the answer says whether the user pressed Stop or Discard. */
  async recordingProgress(jobId: string, lines: string[]): Promise<{ stop: boolean; cancel: boolean }> {
    const resp = await this.post<{ stop: boolean; cancel: boolean }>(`/api/v1/agent/jobs/${encodeURIComponent(jobId)}/recording`, { lines });
    return { stop: Boolean(resp.data && resp.data.stop), cancel: Boolean(resp.data && resp.data.cancel) };
  }

  async complete(jobId: string, completion: Completion): Promise<void> {
    await this.post(`/api/v1/agent/jobs/${encodeURIComponent(jobId)}/complete`, completion);
  }
}
