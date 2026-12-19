import fs from 'fs';
import os from 'os';
import path from 'path';
import { Api, saveRecording, startState } from '../../src/record/save';
import { Recording } from '../../src/record/steps';
import { NewElement } from '../../src/record/types';

type Reply = { status: number; data: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function fakeApi(replies: Record<string, Reply | Reply[]>, onPost?: (p: string) => void) {
  const calls: [string, string, unknown?][] = [];
  const next = (key: string): Reply => {
    const r = replies[key];
    if (Array.isArray(r)) return r.shift() ?? { status: 500, data: {} };
    return r ?? { status: 500, data: { error: `no reply for ${key}` } };
  };
  const api: Api = {
    async get(p) {
      calls.push(['GET', p]);
      return next(`GET ${p}`);
    },
    async post(p, body) {
      onPost?.(p);
      calls.push(['POST', p, body]);
      return next(`POST ${p}`);
    }
  };
  return { api, calls };
}

const PASSWORD = 'pw-never-saved';
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-save-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function recorded() {
  const recording = new Recording({ baseUrl: 'https://shop.test' });
  recording.add({ kind: 'open', url: 'https://shop.test/login' });
  recording.add({ kind: 'fill', element: 'Login.Email', value: 'ann@example.com', sensitive: false });
  recording.add({ kind: 'fill', element: 'Login.Password', sensitive: true });
  recording.add({ kind: 'click', element: 'Login.SignIn' });
  const newElements: NewElement[] = [
    { page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }] },
    { page: 'Login', name: 'SignIn', locators: [{ strategy: 'role', value: 'button', name: 'Sign in' }] }
  ];
  const result = { spec: recording.spec('TC-9', 'web-shop'), newElements, samples: [], notes: [], fragile: [] };
  return { recording, result };
}

const ELEMENTS = '/api/v1/objectrepo/elements';
const VERSIONS = '/api/v1/automation/tests/TC-9/versions';
const file = () => path.join(dir, 'TC-9.recording.json');

describe('startState', () => {
  test('a test with no automation yet starts from version 0 and lists the elements', async () => {
    const { api } = fakeApi({
      'GET /api/v1/automation/tests/TC-9': { status: 404, data: {} },
      'GET /api/v1/objectrepo/elements?application=web%20shop': { status: 200, data: { data: [{ page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }] }] } }
    });
    expect(await startState(api, 'TC-9', 'web shop')).toEqual({ baseVersion: 0, existing: [{ name: 'Login.Email', locators: [{ strategy: 'label', value: 'Email' }] }] });
  });

  test('the latest version is the base', async () => {
    const { api } = fakeApi({
      'GET /api/v1/automation/tests/TC-9': { status: 200, data: { data: { version: 3 } } },
      'GET /api/v1/objectrepo/elements?application=web-shop': { status: 200, data: { data: [] } }
    });
    expect((await startState(api, 'TC-9', 'web-shop')).baseVersion).toBe(3);
  });

  test('a server error stops before the browser opens', async () => {
    const { api } = fakeApi({ 'GET /api/v1/automation/tests/TC-9': { status: 500, data: {} } });
    await expect(startState(api, 'TC-9', 'web-shop')).rejects.toThrow('Could not read TC-9: 500');
  });
});

describe('saveRecording', () => {
  test('writes the file first, then the elements, then the version with baseVersion', async () => {
    const { recording, result } = recorded();
    let fileBeforePost = false;
    const { api, calls } = fakeApi(
      { [`POST ${ELEMENTS}`]: { status: 201, data: { data: {} } }, [`POST ${VERSIONS}`]: { status: 201, data: { data: { version: 4 }, warnings: ['x'] } } },
      () => {
        if (calls.length === 0) fileBeforePost = fs.existsSync(file());
      }
    );
    const out = await saveRecording(api, { testCaseId: 'TC-9', application: 'web-shop', baseVersion: 3, recording, result, outputDir: dir, noSave: false });
    expect(fileBeforePost).toBe(true);
    expect(calls.map((c) => `${c[0]} ${c[1]}`)).toEqual([`POST ${ELEMENTS}`, `POST ${ELEMENTS}`, `POST ${VERSIONS}`]);
    expect(calls[0][2]).toEqual({ application: 'web-shop', page: 'Login', name: 'Email', locators: [{ strategy: 'label', value: 'Email' }] });
    expect(calls[2][2]).toEqual({ spec: recording.spec('TC-9', 'web-shop'), baseVersion: 3 });
    expect(out).toEqual({ file: file(), version: 4, warnings: ['x'], renamed: {} });
    expect((fs.statSync(file()).mode & 0o777).toString(8)).toBe('600');
  });

  test('a name taken meanwhile is renamed in the element and in the steps', async () => {
    const { recording, result } = recorded();
    const { api, calls } = fakeApi({
      [`POST ${ELEMENTS}`]: [{ status: 409, data: { error: 'Login.Email already exists' } }, { status: 201, data: {} }, { status: 201, data: {} }],
      [`POST ${VERSIONS}`]: { status: 201, data: { data: { version: 1 }, warnings: [] } }
    });
    const out = await saveRecording(api, { testCaseId: 'TC-9', application: 'web-shop', baseVersion: 0, recording, result, outputDir: dir, noSave: false });
    expect(out.renamed).toEqual({ 'Login.Email': 'Login.Email2' });
    expect((calls[1][2] as { name: string }).name).toBe('Email2');
    const body = calls[3][2] as { spec: { steps: unknown[] } };
    expect(body.spec.steps[1]).toEqual({ fill: { element: 'Login.Email2', value: 'ann@example.com' } });
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).spec.steps[1].fill.element).toBe('Login.Email2');
  });

  test('a newer version saved meanwhile is a conflict: no retry, the file keeps the recording', async () => {
    const { recording, result } = recorded();
    const { api, calls } = fakeApi({
      [`POST ${ELEMENTS}`]: { status: 201, data: {} },
      [`POST ${VERSIONS}`]: { status: 409, data: { error: 'TC-9 was changed by someone else (now version 5); reload it' } }
    });
    const out = await saveRecording(api, { testCaseId: 'TC-9', application: 'web-shop', baseVersion: 3, recording, result, outputDir: dir, noSave: false });
    expect(out.conflict).toBe(5);
    expect(out.version).toBeUndefined();
    expect(calls).toHaveLength(3);
    expect(fs.existsSync(file())).toBe(true);
  });

  test('--no-save writes the file and calls nothing', async () => {
    const { recording, result } = recorded();
    const { api, calls } = fakeApi({});
    const out = await saveRecording(api, { testCaseId: 'TC-9', application: 'web-shop', baseVersion: 0, recording, result, outputDir: dir, noSave: true });
    expect(calls).toHaveLength(0);
    expect(out).toEqual({ file: file(), warnings: [], renamed: {} });
  });

  test('no such test case: the server message is thrown and the file is still there', async () => {
    const { recording, result } = recorded();
    const { api } = fakeApi({ [`POST ${ELEMENTS}`]: { status: 201, data: {} }, [`POST ${VERSIONS}`]: { status: 404, data: { error: 'No test case TC-9 in this project' } } });
    await expect(saveRecording(api, { testCaseId: 'TC-9', application: 'web-shop', baseVersion: 0, recording, result, outputDir: dir, noSave: false })).rejects.toThrow('No test case TC-9 in this project');
    expect(fs.existsSync(file())).toBe(true);
  });

  test('the file holds no password', async () => {
    const { recording, result } = recorded();
    const { api } = fakeApi({});
    await saveRecording(api, { testCaseId: 'TC-9', application: 'web-shop', baseVersion: 0, recording, result, outputDir: dir, noSave: true });
    const text = fs.readFileSync(file(), 'utf8');
    expect(text).not.toContain(PASSWORD);
    expect(text).toContain('${secret.loginPassword}');
  });
});
