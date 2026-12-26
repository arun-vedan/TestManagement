import { Evidence, ResolvedStep, SessionConfig, StepResult, WebEngine } from '../src/types';

/** A scripted engine: records every call and answers from `outcomes`, keyed by step index. */
export class FakeEngine implements WebEngine {
  id = 'fake';
  capabilities = new Set([
    'keyword:open',
    'keyword:click',
    'keyword:fill',
    'keyword:select',
    'keyword:press',
    'keyword:expect',
    'keyword:expectUrl',
    'keyword:expectTitle',
    'keyword:wait',
    'keyword:capture',
    'screenshot'
  ]);
  calls: string[] = [];
  steps: ResolvedStep[] = [];
  private index = 0;

  constructor(private outcomes: Record<number, StepResult | Error> = {}) {}

  async start(_session: SessionConfig): Promise<void> {
    this.calls.push('start');
  }

  async run(step: ResolvedStep): Promise<StepResult> {
    this.calls.push(`run:${step.keyword}`);
    this.steps.push(step);
    const outcome = this.outcomes[this.index++];
    if (outcome instanceof Error) throw outcome;
    return outcome ?? { status: 'passed', durationMs: 1 };
  }

  async evidence(onFailure: boolean): Promise<Evidence[]> {
    this.calls.push(`evidence:${onFailure}`);
    return [{ kind: 'screenshot', path: '/tmp/failure-1.png', contentType: 'image/png' }];
  }

  async stop(): Promise<void> {
    this.calls.push('stop');
  }
}
