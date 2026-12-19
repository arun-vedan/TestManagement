// srckube-agent record TC-n --app <application> --url <base URL> (RC-01):
// sign in, record in a browser, save through the slice-2 routes.
import path from 'path';
import axios from 'axios';
import { ConfigError } from '../config';
import { TokenSource } from './deviceLogin';
import { Api, saveRecording, startState } from './save';
import { RecordingSession, SessionOptions, SessionResult } from './session';
import { Recording } from './steps';

export interface RecordConfig {
  testCaseId: string;
  application: string;
  url: string;
  server: string;
  project: string;
  keycloak?: string;
  outputDir: string;
  noSave: boolean;
  headless: boolean;
}

export const RECORD_USAGE = `Usage: srckube-agent record TC-<n> --app <application> --url <base URL> --server <srckube URL>
                    [--project <id>] [--keycloak <url>] [--output-dir <dir>] [--no-save] [--headless]

  Opens a browser on the base URL and records what you do as the automated test of TC-<n>.
  Use the toolbar to add a check (Assert), pause, turn the last typed value into a data
  column or a secret, and Stop. Password fields become secrets by themselves.
  You sign in through Keycloak (--keycloak or SRCKUBE_KEYCLOAK_URL) unless
  SRCKUBE_ACCESS_TOKEN is set. The recording is always written to <output-dir>/TC-<n>.recording.json.`;

const FLAGS_WITH_VALUE = new Set(['--app', '--url', '--server', '--project', '--keycloak', '--output-dir']);

export function parseRecordArgs(argv: string[], env: NodeJS.ProcessEnv, home: string): RecordConfig {
  const [testCaseId, ...rest] = argv;
  if (!testCaseId || !/^TC-[0-9]+$/.test(testCaseId)) throw new ConfigError('The first argument must be a test case id such as TC-12');
  const values: Record<string, string> = {};
  let noSave = false;
  let headless = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (FLAGS_WITH_VALUE.has(arg)) {
      const v = rest[i + 1];
      if (v === undefined || v.startsWith('--')) throw new ConfigError(`${arg} needs a value`);
      values[arg] = v;
      i += 1;
    } else if (arg === '--no-save') noSave = true;
    else if (arg === '--headless') headless = true;
    else throw new ConfigError(`Unknown option ${arg}`);
  }
  for (const required of ['--app', '--url', '--server']) if (!values[required]) throw new ConfigError(`${required} is required`);
  if (!/^https?:\/\//.test(values['--url'])) throw new ConfigError('--url must start with http:// or https://');
  return {
    testCaseId,
    application: values['--app'],
    url: values['--url'],
    server: values['--server'],
    project: values['--project'] ?? env.SRCKUBE_PROJECT ?? '1',
    keycloak: values['--keycloak'] ?? env.SRCKUBE_KEYCLOAK_URL,
    outputDir: values['--output-dir'] ?? path.join(home, '.srckube', 'agent', 'recordings'),
    noSave,
    headless
  };
}

type Session = Pick<RecordingSession, 'start' | 'done' | 'stop'> & { readonly steps: Recording; result(): SessionResult };

export interface RecordDeps {
  tokens: TokenSource;
  log: (line: string) => void;
  api?: Api;
  createSession?: (opts: SessionOptions) => Session;
  signal?: AbortSignal;
}

/** The user API, as the signed-in tester, scoped to the project. */
export function httpApi(server: string, project: string, tokens: TokenSource): Api {
  const client = axios.create({ baseURL: server, validateStatus: () => true, headers: { 'X-Project-Id': project } });
  client.interceptors.request.use(async (config) => {
    config.headers.Authorization = `Bearer ${await tokens.token()}`;
    return config;
  });
  return {
    get: async (p) => {
      const r = await client.get(p);
      return { status: r.status, data: r.data };
    },
    post: async (p, body) => {
      const r = await client.post(p, body);
      return { status: r.status, data: r.data };
    }
  };
}

export async function runRecord(config: RecordConfig, deps: RecordDeps): Promise<number> {
  const { log } = deps;
  const api = deps.api ?? httpApi(config.server, config.project, deps.tokens);
  const { baseVersion, existing } = await startState(api, config.testCaseId, config.application);
  const session = (deps.createSession ?? ((o) => new RecordingSession(o)))({
    testCaseId: config.testCaseId,
    application: config.application,
    baseUrl: config.url,
    existing,
    headless: config.headless,
    log
  });
  const stop = () => void session.stop();
  deps.signal?.addEventListener('abort', stop, { once: true });
  log(`Recording ${config.testCaseId} on ${config.url} (${existing.length} known elements, from version ${baseVersion}). Press Stop on the toolbar, or Ctrl+C, to save.`);
  await session.start();
  await session.done;
  await session.stop();
  deps.signal?.removeEventListener('abort', stop);

  const result = session.result();
  const outcome = await saveRecording(api, { testCaseId: config.testCaseId, application: config.application, baseVersion, recording: session.steps, result, outputDir: config.outputDir, noSave: config.noSave });
  for (const [from, to] of Object.entries(outcome.renamed)) log(`${from} was taken meanwhile; saved as ${to}`);
  for (const note of result.notes) log(`Note: ${note}`);
  for (const name of result.fragile) log(`Fragile: ${name} has only positional locators`);
  for (const s of result.samples) log(`Data sample: ${s.column} = ${s.value}`);
  if (outcome.conflict !== undefined) {
    log(`${config.testCaseId} is now at version ${outcome.conflict}: someone saved it while you recorded. Nothing was overwritten; your recording is in ${outcome.file}`);
    return 2;
  }
  if (config.noSave) {
    log(`Not saved (--no-save). The recording is in ${outcome.file}`);
    return 0;
  }
  log(`Saved ${config.testCaseId} version ${outcome.version} with ${result.newElements.length} new elements. A copy is in ${outcome.file}`);
  for (const w of outcome.warnings) log(`Warning: ${w}`);
  return 0;
}
