import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseRecordArgs, runRecord, RecordConfig } from '../../src/record/command';
import { ConfigError } from '../../src/config';
import { staticToken } from '../../src/record/deviceLogin';
import { Recording } from '../../src/record/steps';
import type { Api } from '../../src/record/save';

const HOME = '/home/ann';
const base = ['TC-12', '--app', 'web-shop', '--url', 'https://shop.test', '--server', 'https://api.test'];

describe('parseRecordArgs', () => {
  test('reads every flag', () => {
    const c = parseRecordArgs([...base, '--project', '4', '--keycloak', 'https://auth.test', '--output-dir', '/tmp/r', '--no-save', '--headless'], {}, HOME);
    expect(c).toEqual({ testCaseId: 'TC-12', application: 'web-shop', url: 'https://shop.test', server: 'https://api.test', project: '4', keycloak: 'https://auth.test', outputDir: '/tmp/r', noSave: true, headless: true });
  });

  test('defaults: project from SRCKUBE_PROJECT or 1, keycloak from SRCKUBE_KEYCLOAK_URL, recordings under ~/.srckube', () => {
    expect(parseRecordArgs(base, { SRCKUBE_KEYCLOAK_URL: 'https://kc.test' }, HOME)).toMatchObject({
      project: '1',
      keycloak: 'https://kc.test',
      outputDir: path.join(HOME, '.srckube', 'agent', 'recordings'),
      noSave: false,
      headless: false
    });
    expect(parseRecordArgs(base, { SRCKUBE_PROJECT: '9' }, HOME).project).toBe('9');
  });

  test.each([
    [['TC-12', '--url', 'https://shop.test', '--server', 'https://api.test'], '--app'],
    [['TC-12', '--app', 'a', '--server', 'https://api.test'], '--url'],
    [['TC-12', '--app', 'a', '--url', 'https://shop.test'], '--server'],
    [['12', '--app', 'a', '--url', 'https://shop.test', '--server', 'https://api.test'], 'TC-'],
    [['TC-12', '--app', 'a', '--url', 'ftp://shop.test', '--server', 'https://api.test'], 'http'],
    [[...base, '--bogus'], '--bogus']
  ])('%j is refused, naming %s', (argv, word) => {
    expect(() => parseRecordArgs(argv, {}, HOME)).toThrow(ConfigError);
    expect(() => parseRecordArgs(argv, {}, HOME)).toThrow(word);
  });
});

describe('runRecord', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-cmd-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function fakeSession() {
    let finish!: () => void;
    const recording = new Recording({ baseUrl: 'https://shop.test' });
    recording.add({ kind: 'open', url: 'https://shop.test/' });
    const s = {
      started: false,
      done: new Promise<void>((r) => (finish = r)),
      async start() {
        s.started = true;
        return {} as never;
      },
      async stop() {
        finish();
      },
      get steps() {
        return recording;
      },
      result: () => ({ spec: recording.spec('TC-12', 'web-shop'), newElements: [], samples: [], notes: [], fragile: [] })
    };
    return s;
  }

  const api = (versionStatus = 201): Api & { posts: string[] } => {
    const posts: string[] = [];
    return {
      posts,
      async get(p) {
        return p.startsWith('/api/v1/automation') ? { status: 404, data: {} } : { status: 200, data: { data: [] } };
      },
      async post(p) {
        posts.push(p);
        return versionStatus === 201 ? { status: 201, data: { data: { version: 1 }, warnings: [] } } : { status: 409, data: { error: 'TC-12 was changed by someone else (now version 2); reload it' } };
      }
    };
  };
  const config = (): RecordConfig => ({ testCaseId: 'TC-12', application: 'web-shop', url: 'https://shop.test', server: 'https://api.test', project: '1', outputDir: dir, noSave: false, headless: true });

  test('Ctrl+C stops the recording and it is still saved', async () => {
    const session = fakeSession();
    const controller = new AbortController();
    const lines: string[] = [];
    const a = api();
    const run = runRecord(config(), { tokens: staticToken('t'), log: (l) => void lines.push(l), api: a, createSession: () => session, signal: controller.signal });
    while (!session.started) await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    expect(await run).toBe(0);
    expect(a.posts).toEqual(['/api/v1/automation/tests/TC-12/versions']);
    expect(lines.join('\n')).toContain('Saved TC-12 version 1');
  });

  test('a version conflict exits 2 and points at the file', async () => {
    const session = fakeSession();
    const lines: string[] = [];
    const run = runRecord(config(), { tokens: staticToken('t'), log: (l) => void lines.push(l), api: api(409), createSession: () => session });
    while (!session.started) await new Promise((r) => setTimeout(r, 5));
    await session.stop();
    expect(await run).toBe(2);
    expect(lines.join('\n')).toContain('now at version 2');
    expect(lines.join('\n')).toContain(path.join(dir, 'TC-12.recording.json'));
  });
});
