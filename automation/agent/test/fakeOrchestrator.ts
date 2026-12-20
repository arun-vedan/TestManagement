import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';

export interface Call {
  method: string;
  path: string;
  token?: string;
  body: any;
}

/**
 * An in-process stand-in for the orchestrator's agent routes. It records
 * every call and hands out the jobs it was given, one per claim. Hooks let a
 * test answer differently: fail a claim, ask for cancel, refuse the token.
 */
export class FakeOrchestrator {
  calls: Call[] = [];
  jobs: any[] = [];
  completed: Record<string, any> = {};
  cancelAfterStep: number | null = null;
  claimFailures = 0;
  rejectToken = false;
  /** AM-16: what POST /jobs/:jobId/secrets answers, per job. */
  jobSecrets: Record<string, Array<{ name: string; value: string }>> = {};
  secretsFailure = false;
  /** Called with each step report before it is answered. */
  onStep: ((body: any) => void) | null = null;
  url = '';
  private server?: http.Server;
  private onComplete: Array<() => void> = [];

  async start(): Promise<void> {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      this.calls.push({ method: req.method, path: req.path, token: req.header('x-runner-token'), body: req.body });
      if (this.rejectToken) return res.status(401).json({ success: false, error: 'Runner token missing or invalid' });
      next();
    });
    app.post('/api/v1/agent/heartbeat', (req, res) => res.json({ success: true, data: { runnerId: 'RNR-1', projectId: 1, capabilities: [] } }));
    app.post('/api/v1/agent/jobs/claim', async (req, res) => {
      if (this.claimFailures > 0) {
        this.claimFailures -= 1;
        return res.status(503).json({ success: false, error: 'unavailable' });
      }
      const job = this.jobs.shift();
      if (job) return res.json({ success: true, data: job });
      await new Promise((r) => setTimeout(r, Math.min(Number(req.body.waitMs) || 0, 50)));
      res.status(204).end();
    });
    app.post('/api/v1/agent/jobs/:jobId/steps', (req, res) => {
      if (this.onStep) this.onStep(req.body);
      const cancel = this.cancelAfterStep !== null && req.body.index >= this.cancelAfterStep;
      res.json({ success: true, data: { cancel } });
    });
    app.post('/api/v1/agent/jobs/:jobId/secrets', (req, res) => {
      if (this.secretsFailure) return res.status(500).json({ success: false, error: 'boom' });
      res.json({ success: true, data: { secrets: this.jobSecrets[req.params.jobId] || [] } });
    });
    app.post('/api/v1/agent/jobs/:jobId/complete', (req, res) => {
      this.completed[req.params.jobId] = req.body;
      res.json({ success: true, data: {} });
      this.onComplete.splice(0).forEach((f) => f());
    });
    this.server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    this.url = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
  }

  /** Resolves when the next complete arrives. */
  nextComplete(): Promise<void> {
    return new Promise((r) => this.onComplete.push(r));
  }

  steps(jobId: string): any[] {
    return this.calls.filter((c) => c.path === `/api/v1/agent/jobs/${jobId}/steps`).map((c) => c.body);
  }

  async stop(): Promise<void> {
    await new Promise((r) => this.server?.close(r));
  }
}
