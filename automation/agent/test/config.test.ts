import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadConfig, ConfigError } from '../src/config';

const TOKEN = 'srk_rnr_' + 'a'.repeat(43);
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-agent-cfg-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const tokenFile = (mode: number) => {
  const file = path.join(dir, 'token');
  fs.writeFileSync(file, TOKEN + '\n');
  fs.chmodSync(file, mode);
  return file;
};

describe('loadConfig', () => {
  test('takes the token from SRCKUBE_RUNNER_TOKEN, with defaults', () => {
    const cfg = loadConfig(['--server', 'http://localhost:8000'], { SRCKUBE_RUNNER_TOKEN: TOKEN }, '/home/ann');
    expect(cfg).toEqual({
      server: 'http://localhost:8000',
      token: TOKEN,
      headed: false,
      once: false,
      outputDir: path.join('/home/ann', '.srckube', 'agent', 'runs')
    });
  });

  test('reads a token file that only its owner can read, trimming the newline', () => {
    const cfg = loadConfig(['--server', 'http://x', '--token-file', tokenFile(0o600)], {}, dir);
    expect(cfg.token).toBe(TOKEN);
  });

  test('refuses a token file others can read', () => {
    const file = tokenFile(0o644);
    expect(() => loadConfig(['--server', 'http://x', '--token-file', file], {}, dir)).toThrow(
      `Token file ${file} must not be readable by others (chmod 600)`
    );
  });

  test('refuses a token on the command line', () => {
    expect(() => loadConfig(['--server', 'http://x', '--token', TOKEN], {}, dir)).toThrow(
      'Pass the token through SRCKUBE_RUNNER_TOKEN or --token-file, never on the command line'
    );
  });

  test('says how to give a token when there is none', () => {
    expect(() => loadConfig(['--server', 'http://x'], {}, dir)).toThrow('Set SRCKUBE_RUNNER_TOKEN or pass --token-file');
  });

  test('needs a server address, http or https', () => {
    expect(() => loadConfig([], { SRCKUBE_RUNNER_TOKEN: TOKEN }, dir)).toThrow(ConfigError);
    expect(() => loadConfig(['--server', 'ftp://x'], { SRCKUBE_RUNNER_TOKEN: TOKEN }, dir)).toThrow('--server must be an http or https address');
  });

  test('flags: --headed, --once, --output-dir; trailing slash dropped from server', () => {
    const cfg = loadConfig(['--server', 'https://srckube.example/', '--headed', '--once', '--output-dir', '/tmp/runs'], { SRCKUBE_RUNNER_TOKEN: TOKEN }, dir);
    expect(cfg).toMatchObject({ server: 'https://srckube.example', headed: true, once: true, outputDir: '/tmp/runs' });
  });

  test('an unknown option is refused', () => {
    expect(() => loadConfig(['--server', 'http://x', '--fast'], { SRCKUBE_RUNNER_TOKEN: TOKEN }, dir)).toThrow('Unknown option --fast');
  });
});
