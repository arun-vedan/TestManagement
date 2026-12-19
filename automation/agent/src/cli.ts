#!/usr/bin/env node
// srckube-agent: run queued srckube tests on this machine (EX-05), or
// record one (srckube-agent record …, RC-01).

import os from 'os';
import { PlaywrightEngine } from '@srckube/automation-engine';
import { loadConfig, ConfigError, USAGE } from './config';
import { OrchestratorClient } from './client';
import { envSecrets } from './secrets';
import { runAgent } from './agent';
import axios from 'axios';
import { chromium } from 'playwright-core';
import { parseRecordArgs, runRecord, RECORD_USAGE } from './record/command';
import { deviceLogin, staticToken } from './record/deviceLogin';

async function main(): Promise<number> {
  if (process.argv[2] === 'record') return record(process.argv.slice(3));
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

// srckube-agent record … (RC-01): see src/record/command.ts.
async function record(argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.length === 0) {
    process.stdout.write(`${RECORD_USAGE}\n`);
    return argv.length === 0 ? 64 : 0;
  }
  let config;
  try {
    config = parseRecordArgs(argv, process.env, os.homedir());
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n\n${RECORD_USAGE}\n`);
      return 64;
    }
    throw err;
  }
  const log = (line: string) => process.stdout.write(`${line}\n`);
  let tokens;
  if (process.env.SRCKUBE_ACCESS_TOKEN) tokens = staticToken(process.env.SRCKUBE_ACCESS_TOKEN);
  else if (config.keycloak) tokens = await signIn(config.keycloak, log);
  else {
    process.stderr.write('Set --keycloak or SRCKUBE_KEYCLOAK_URL so you can sign in\n');
    return 64;
  }
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  return runRecord(config, { tokens, log, signal: controller.signal });
}

/** Device sign-in in a browser window of its own, closed once signed in. */
async function signIn(keycloakUrl: string, log: (line: string) => void) {
  const browser = await chromium.launch({ headless: false });
  try {
    const page = await browser.newPage();
    return await deviceLogin({
      keycloakUrl,
      post: async (url, form) => {
        const r = await axios.post(url, new URLSearchParams(form).toString(), { headers: { 'content-type': 'application/x-www-form-urlencoded' }, validateStatus: () => true });
        return { status: r.status, data: r.data };
      },
      open: async (url) => {
        log('Sign in to srckube in the browser window that just opened.');
        await page.goto(url);
      }
    });
  } finally {
    await browser.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`srckube-agent failed: ${(err as Error).message}\n`);
    process.exit(1);
  }
);
