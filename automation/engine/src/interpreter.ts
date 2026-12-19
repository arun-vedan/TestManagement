// The step interpreter (AM-03). It validates a spec, refuses steps the engine
// cannot run before any browser starts (the run-time half of WE-04), resolves
// each step's references and element, and hands the engine ResolvedSteps one
// at a time, stopping at the first failure.
//
// Secrets: every secret value resolved during the run is masked in summaries,
// error messages and thrown errors before they leave this module (GV-02).
// Engines and browsers can quote typed text in their errors; masking here
// means no adapter has to get that right on its own.

import { validateSpec, AutomationSpec, Step, ValidationError } from '@srckube/automation-spec';
import { ElementResolver } from './elements';
import { resolveValue, ResolutionContext, UnresolvedReferenceError } from './resolve';
import { Evidence, ResolvedElement, ResolvedStep, SessionConfig, StepError, StepResult, WebEngine } from './types';

export const MASK = '••••';

export interface RunOptions {
  engine: WebEngine;
  elements: ElementResolver;
  context: ResolutionContext;
  session: SessionConfig;
  /**
   * Called after each step with its record, already masked. A host streams
   * steps with it (the local agent reports them to the orchestrator) and can
   * return { cancel: true } to stop the run after this step (EX-06). A throw
   * fails the run: the host could not deliver the step.
   */
  onStep?: (record: StepRecord) => Promise<StepReply | void> | StepReply | void;
}

export interface StepReply {
  cancel?: boolean;
}

export interface StepRecord {
  /** 0-based position in the spec. */
  index: number;
  keyword: string;
  /** The step as a sentence, with secrets masked. */
  summary: string;
  result: StepResult;
}

export interface RunResult {
  status: 'passed' | 'failed' | 'cancelled';
  steps: StepRecord[];
  evidence: Evidence[];
  /** A failure that belongs to no single step, such as an unsupported keyword or a browser that would not start. */
  error?: StepError;
  /** Present when the spec itself is invalid. */
  errors?: ValidationError[];
}

class StepResolutionError extends Error {}

function keywordOf(step: Step): string {
  return Object.keys(step)[0];
}

function quote(value: string, sensitive: boolean): string {
  return sensitive ? MASK : `"${value}"`;
}

function summarise(step: ResolvedStep): string {
  switch (step.keyword) {
    case 'open':
      return `Open ${step.url}`;
    case 'click':
      return `Click ${step.element.name}`;
    case 'fill':
      return `Fill ${step.element.name} with ${quote(step.value, step.sensitive)}`;
    case 'select':
      return `Select "${step.option}" in ${step.element.name}`;
    case 'press':
      return `Press ${step.key} in ${step.element.name}`;
    case 'expect':
      return step.visible ? `Expect ${step.element.name} to be visible` : `Expect ${step.element.name} to contain "${step.contains}"`;
  }
}

export async function runSpec(spec: unknown, options: RunOptions): Promise<RunResult> {
  const { engine, elements, context, session } = options;

  const validation = validateSpec(spec);
  if (!validation.valid) {
    return {
      status: 'failed',
      steps: [],
      evidence: [],
      error: { kind: 'error', message: 'The test is not a valid srckube/v1 spec' },
      errors: validation.errors
    };
  }
  const steps = (spec as AutomationSpec).steps;

  const unsupported = steps.findIndex((s) => !engine.capabilities.has(`keyword:${keywordOf(s)}`));
  if (unsupported !== -1) {
    return {
      status: 'failed',
      steps: [],
      evidence: [],
      error: {
        kind: 'unsupported',
        message: `The ${engine.id} engine cannot run step ${unsupported + 1} (${keywordOf(steps[unsupported])})`
      }
    };
  }

  const secrets = new Set<string>();
  // Longest first, so a composite value is masked whole before its parts.
  const mask = (text: string): string => {
    let out = text;
    for (const s of [...secrets].sort((a, b) => b.length - a.length)) if (s) out = out.split(s).join(MASK);
    return out;
  };
  const value = (template: string) => {
    const resolved = resolveValue(template, context);
    if (resolved.sensitive) {
      secrets.add(resolved.value);
      for (const raw of resolved.secrets ?? []) secrets.add(raw);
    }
    return resolved;
  };
  const element = (name: string): ResolvedElement => {
    const found = elements.resolve(name);
    if (!found) throw new StepResolutionError(`Element ${name} is not in the object repository`);
    return found;
  };
  const resolveStep = (step: Step): ResolvedStep => {
    if ('open' in step) return { keyword: 'open', url: value(step.open.url).value };
    if ('click' in step) return { keyword: 'click', element: element(step.click.element) };
    if ('fill' in step) {
      const v = value(step.fill.value);
      return { keyword: 'fill', element: element(step.fill.element), value: v.value, sensitive: v.sensitive };
    }
    if ('select' in step) return { keyword: 'select', element: element(step.select.element), option: value(step.select.option).value };
    if ('press' in step) return { keyword: 'press', element: element(step.press.element), key: step.press.key };
    if ('expect' in step) {
      const e = step.expect;
      return e.visible
        ? { keyword: 'expect', element: element(e.element), visible: true }
        : { keyword: 'expect', element: element(e.element), contains: value(e.contains as string).value };
    }
    // Unreachable: the capability check above refused every other keyword.
    throw new StepResolutionError(`Step keyword ${keywordOf(step)} has no web form`);
  };

  const records: StepRecord[] = [];
  let evidence: Evidence[] = [];
  let status: RunResult['status'] = 'passed';
  let runError: StepError | undefined;

  try {
    await engine.start(session);
  } catch (err) {
    await engine.stop().catch(() => undefined);
    return {
      status: 'failed',
      steps: [],
      evidence: [],
      error: { kind: 'error', message: mask(`The ${engine.id} engine did not start: ${(err as Error).message}`) }
    };
  }

  try {
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      const keyword = keywordOf(step);
      let resolved: ResolvedStep | undefined;
      let result: StepResult;
      const started = Date.now();
      try {
        resolved = resolveStep(step);
        result = await engine.run(resolved);
      } catch (err) {
        const kind = err instanceof UnresolvedReferenceError || err instanceof StepResolutionError ? 'unresolved' : 'error';
        result = { status: 'failed', durationMs: Date.now() - started, error: { kind, message: (err as Error).message } };
      }
      if (result.error) result = { ...result, error: { ...result.error, message: mask(result.error.message) } };
      const record: StepRecord = { index, keyword, summary: mask(resolved ? summarise(resolved) : `Step ${index + 1} (${keyword})`), result };
      records.push(record);
      let reply: StepReply | void = undefined;
      if (options.onStep) {
        try {
          reply = await options.onStep(record);
        } catch (err) {
          status = 'failed';
          runError = { kind: 'error', message: mask(`The run could not report step ${index + 1}: ${(err as Error).message}`) };
          break;
        }
      }
      if (result.status === 'failed') {
        status = 'failed';
        break;
      }
      if (reply && reply.cancel && index < steps.length - 1) {
        status = 'cancelled';
        break;
      }
    }
    if (status === 'failed' && !runError) {
      evidence = await engine.evidence(true).catch(() => []);
    }
  } catch (err) {
    status = 'failed';
    runError = { kind: 'error', message: mask((err as Error).message) };
  } finally {
    await engine.stop().catch(() => undefined);
  }

  return { status, steps: records, evidence, ...(runError ? { error: runError } : {}) };
}
