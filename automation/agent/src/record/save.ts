// Saving a recording (RC-01): the local file first, so nothing is lost, then
// the new elements through objectRepo, then the spec as a new version with
// baseVersion through automationService (AD-11). Saves already accept steps
// whose elements are missing and answer with warnings.
import fs from 'fs';
import path from 'path';
import type { ResolvedElement } from '@srckube/automation-engine';
import type { SessionResult } from './session';
import { Recording } from './steps';
import { NewElement } from './types';

export interface Api {
  get(path: string): Promise<{ status: number; data: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  post(path: string, body: unknown): Promise<{ status: number; data: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface SaveOutcome {
  file: string;
  version?: number;
  warnings: string[];
  renamed: Record<string, string>;
  conflict?: number;
}

const message = (r: { status: number; data: any }) => (r.data && typeof r.data.error === 'string' ? r.data.error : `the server answered ${r.status}`); // eslint-disable-line @typescript-eslint/no-explicit-any

/** Where the recording starts from: the latest version (0 when none) and the application's elements. */
export async function startState(api: Api, testCaseId: string, application: string): Promise<{ baseVersion: number; existing: ResolvedElement[] }> {
  const latest = await api.get(`/api/v1/automation/tests/${testCaseId}`);
  if (latest.status !== 200 && latest.status !== 404) throw new Error(`Could not read ${testCaseId}: ${latest.status}`);
  const baseVersion = latest.status === 200 ? latest.data.data.version : 0;
  const list = await api.get(`/api/v1/objectrepo/elements?application=${encodeURIComponent(application)}`);
  if (list.status !== 200) throw new Error(`Could not read the elements of ${application}: ${list.status}`);
  const existing = (list.data.data as { page: string; name: string; locators: ResolvedElement['locators'] }[]).map((e) => ({ name: `${e.page}.${e.name}`, locators: e.locators }));
  return { baseVersion, existing };
}

function writeFile(file: string, recording: Recording, opts: { testCaseId: string; application: string }, elements: NewElement[], result: SessionResult) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = { spec: recording.spec(opts.testCaseId, opts.application), newElements: elements, samples: result.samples, notes: result.notes, fragile: result.fragile };
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

export async function saveRecording(
  api: Api,
  opts: { testCaseId: string; application: string; baseVersion: number; recording: Recording; result: SessionResult; outputDir: string; noSave: boolean }
): Promise<SaveOutcome> {
  const { recording, result } = opts;
  const file = path.join(opts.outputDir, `${opts.testCaseId}.recording.json`);
  const elements = result.newElements.map((e) => ({ ...e }));
  writeFile(file, recording, opts, elements, result);
  if (opts.noSave) return { file, warnings: [], renamed: {} };

  const renamed: Record<string, string> = {};
  const taken = new Set(elements.map((e) => `${e.page}.${e.name}`));
  for (const element of elements) {
    let resp = await api.post('/api/v1/objectrepo/elements', { application: opts.application, page: element.page, name: element.name, locators: element.locators });
    if (resp.status === 409) {
      const old = `${element.page}.${element.name}`;
      let n = 2;
      while (taken.has(`${element.page}.${element.name.replace(/\d+$/, '')}${n}`)) n += 1;
      element.name = `${element.name.replace(/\d+$/, '')}${n}`;
      const next = `${element.page}.${element.name}`;
      taken.add(next);
      recording.rename(old, next);
      renamed[old] = next;
      resp = await api.post('/api/v1/objectrepo/elements', { application: opts.application, page: element.page, name: element.name, locators: element.locators });
    }
    if (resp.status !== 201) throw new Error(`Saving element ${element.page}.${element.name}: ${message(resp)}`);
  }
  if (Object.keys(renamed).length > 0) writeFile(file, recording, opts, elements, result);

  const saved = await api.post(`/api/v1/automation/tests/${opts.testCaseId}/versions`, { spec: recording.spec(opts.testCaseId, opts.application), baseVersion: opts.baseVersion });
  if (saved.status === 409) {
    const now = /now version (\d+)/.exec(message(saved));
    return { file, warnings: [], renamed, conflict: now ? Number(now[1]) : undefined };
  }
  if (saved.status !== 201) throw new Error(message(saved));
  return { file, version: saved.data.data.version, warnings: saved.data.warnings ?? [], renamed };
}
