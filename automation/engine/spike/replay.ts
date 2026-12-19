// AM-03 exit criterion and the requirements' Reliability target: a login spec
// replays green N times in a row (default 20) on Chromium.
//
// Each run is a fresh engine and a fresh browser, so one run's cookies or
// page state cannot carry the next one. The spec comes from YAML through the
// real parser and validator; the password enters only through `secrets`,
// never through the spec file.
//
//   npm run spike                 # 20 runs, headless
//   npm run spike -- --runs 50 --headed

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from 'playwright-core';
import { parseSpecYaml } from '@srckube/automation-spec';
import { PlaywrightEngine, runSpec, staticElements, Locator } from '../src';
import { startLoginApp } from '../fixtures/login-app/server';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main(): Promise<number> {
  const runs = Number(arg('runs') ?? 20);
  const headless = !process.argv.includes('--headed');
  const email = 'ann@example.com';
  const password = crypto.randomBytes(12).toString('base64url');

  const { spec, errors } = parseSpecYaml(fs.readFileSync(path.join(__dirname, 'login.spec.yaml'), 'utf8'));
  if (!spec) {
    console.error('login.spec.yaml is invalid:', errors);
    return 2;
  }
  const elements = staticElements(JSON.parse(fs.readFileSync(path.join(__dirname, 'elements.json'), 'utf8')) as Record<string, Locator[]>);
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-spike-'));
  const app = await startLoginApp({ email, password });

  const probe = await chromium.launch({ headless });
  const browserVersion = probe.version();
  await probe.close();
  const pkg = require('playwright-core/package.json') as { version: string };

  console.log(`srckube engine spike — ${new Date().toISOString()}`);
  console.log(`spec ${spec.testCase} (${spec.steps.length} steps) · playwright-core ${pkg.version} · Chromium ${browserVersion} · ${headless ? 'headless' : 'headed'} · node ${process.version} · ${os.platform()} ${os.arch()}`);
  console.log(`app ${app.url} · evidence ${outRoot}`);

  let passed = 0;
  const durations: number[] = [];
  for (let n = 1; n <= runs; n += 1) {
    const started = Date.now();
    const result = await runSpec(spec, {
      engine: new PlaywrightEngine(),
      elements,
      context: { env: { baseUrl: app.url }, data: { email }, vars: {}, secrets: (name) => (name === 'loginPassword' ? password : undefined) },
      session: { browser: 'chromium', headless, outputDir: path.join(outRoot, `run-${String(n).padStart(2, '0')}`) }
    });
    const ms = Date.now() - started;
    durations.push(ms);
    if (result.status === 'passed') passed += 1;
    const label = `run ${String(n).padStart(2, '0')}/${runs}`;
    const steps = result.steps.map((s) => `${s.result.status === 'passed' ? '✓' : '✗'}${s.result.durationMs}`).join(' ');
    console.log(`${label}  ${result.status.padEnd(6)}  ${String(ms).padStart(5)} ms  [${steps}]`);
    if (result.status !== 'passed') {
      const failed = result.steps.find((s) => s.result.status === 'failed');
      console.log(`         ${failed ? `${failed.summary}: ${failed.result.error?.message}` : result.error?.message}`);
      for (const e of result.evidence) console.log(`         evidence: ${e.path}`);
    }
  }
  await app.close();

  const sorted = [...durations].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  console.log(`${passed}/${runs} passed · median ${median} ms · min ${sorted[0]} ms · max ${sorted[sorted.length - 1]} ms`);
  if (passed === runs) fs.rmSync(outRoot, { recursive: true, force: true });
  return passed === runs ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
