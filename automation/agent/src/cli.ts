#!/usr/bin/env node
// srckube-agent: run queued srckube tests on this machine (EX-05).

import os from 'os';
import { PlaywrightEngine } from '@srckube/automation-engine';
import { loadConfig, ConfigError, USAGE } from './config';
import { OrchestratorClient } from './client';
import { envSecrets } from './secrets';
import { runAgent } from './agent';

async function main(): Promise<number> {
  let config;
  try {
    config = loadConfig(process.argv.slice(2), process.env, os.homedir());
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n\n${USAGE}\n`);
      return 64;
    }
    throw err;
  }
  const controller = new AbortController();
  const stop = () => {
    process.stderr.write('Stopping: the current job, if any, will be reported as stopped.\n');
    controller.abort();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return runAgent({
    client: new OrchestratorClient(config.server, config.token),
    engineFactory: () => new PlaywrightEngine(),
    secrets: envSecrets(process.env),
    outputDir: config.outputDir,
    headed: config.headed,
    once: config.once,
    signal: controller.signal,
    log: (line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`)
  });
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`srckube-agent failed: ${(err as Error).message}\n`);
    process.exit(1);
  }
);
