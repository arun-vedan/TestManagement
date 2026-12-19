// Command-line configuration for srckube-agent.
//
// The runner token is a credential: it comes from SRCKUBE_RUNNER_TOKEN or a
// file only its owner can read, never from the command line, where any user
// on the machine could see it in the process list.

import fs from 'fs';
import path from 'path';

export interface AgentConfig {
  server: string;
  token: string;
  headed: boolean;
  once: boolean;
  outputDir: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export const USAGE = `Usage: srckube-agent --server <url> [--token-file <file>] [--headed] [--once] [--output-dir <dir>]

  The runner token comes from SRCKUBE_RUNNER_TOKEN or --token-file (chmod 600).
  Secrets a test uses, \${secret.name}, come from SRCKUBE_SECRET_NAME variables.`;

export function loadConfig(argv: string[], env: NodeJS.ProcessEnv, home: string): AgentConfig {
  let server: string | undefined;
  let tokenFile: string | undefined;
  let outputDir = path.join(home, '.srckube', 'agent', 'runs');
  let headed = false;
  let once = false;

  const value = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new ConfigError(`${flag} needs a value`);
    return v;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--server':
        server = value(i, arg);
        i += 1;
        break;
      case '--token-file':
        tokenFile = value(i, arg);
        i += 1;
        break;
      case '--output-dir':
        outputDir = value(i, arg);
        i += 1;
        break;
      case '--headed':
        headed = true;
        break;
      case '--once':
        once = true;
        break;
      case '--token':
        throw new ConfigError('Pass the token through SRCKUBE_RUNNER_TOKEN or --token-file, never on the command line');
      default:
        throw new ConfigError(`Unknown option ${arg}`);
    }
  }

  if (!server) throw new ConfigError('--server is required, such as --server https://srckube.example');
  let parsed: URL;
  try {
    parsed = new URL(server);
  } catch {
    throw new ConfigError('--server must be an http or https address');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new ConfigError('--server must be an http or https address');

  let token = env.SRCKUBE_RUNNER_TOKEN;
  if (tokenFile) {
    const stat = fs.statSync(tokenFile);
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
      throw new ConfigError(`Token file ${tokenFile} must not be readable by others (chmod 600)`);
    }
    token = fs.readFileSync(tokenFile, 'utf8').trim();
  }
  if (!token) throw new ConfigError('Set SRCKUBE_RUNNER_TOKEN or pass --token-file');

  return { server: server.replace(/\/+$/, ''), token, headed, once, outputDir };
}
