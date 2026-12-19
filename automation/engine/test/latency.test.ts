import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { AddressInfo } from 'net';
import { PlaywrightEngine } from '../src/playwright/adapter';
import { ResolvedElement } from '../src/types';

// NFR (engine overhead under 50 ms per step): once the page has changed,
// an `expect` step must notice within 50 ms. The page reports the moment it
// changed with a request to /changed; the server stamps it on Node's clock,
// so the lag is measured on one clock: step finished minus change seen.

jest.setTimeout(120_000);

const MAX_LAG_MS = 50;
const RUNS = 8;

const Target = (): ResolvedElement => ({ name: 'Page.Target', locators: [{ strategy: 'testId', value: 'target' }] });

function page(kind: 'late-element' | 'late-text', delayMs: number): string {
  const change =
    kind === 'late-element'
      ? `const d = document.createElement('div'); d.dataset.testid = 'target'; d.textContent = 'Ready now'; document.body.appendChild(d);`
      : `document.querySelector('[data-testid=target]').textContent = 'Ready now';`;
  const initial = kind === 'late-text' ? '<div data-testid="target">Loading</div>' : '';
  return `<!doctype html><html><body>${initial}<script>
setTimeout(() => { ${change} fetch('/changed'); }, ${delayMs});
</script></body></html>`;
}

let server: http.Server;
let base: string;
let changedAt = 0;
let outputDir: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/changed') {
      changedAt = Date.now();
      res.end('ok');
      return;
    }
    const kind = url.pathname === '/late-text' ? 'late-text' : 'late-element';
    res.setHeader('content-type', 'text/html');
    res.end(page(kind, Number(url.searchParams.get('delay') ?? '300')));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srckube-latency-'));
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(outputDir, { recursive: true, force: true });
});

async function lags(kind: 'late-element' | 'late-text', step: 'contains' | 'visible'): Promise<number[]> {
  const engine = new PlaywrightEngine();
  await engine.start({ browser: 'chromium', headless: true, outputDir });
  const out: number[] = [];
  try {
    for (let i = 0; i < RUNS; i += 1) {
      changedAt = 0;
      const delay = 150 + i * 47; // spread the change across the old backoff schedule
      expect(await engine.run({ keyword: 'open', url: `${base}/${kind}?delay=${delay}` })).toMatchObject({ status: 'passed' });
      const result =
        step === 'contains'
          ? await engine.run({ keyword: 'expect', element: Target(), contains: 'Ready' })
          : await engine.run({ keyword: 'expect', element: Target(), visible: true });
      const finished = Date.now();
      expect(result).toMatchObject({ status: 'passed' });
      // Let the page's /changed request land before reading the stamp.
      for (let wait = 0; changedAt === 0 && wait < 50; wait += 1) await new Promise((r) => setTimeout(r, 10));
      expect(changedAt).toBeGreaterThan(0);
      out.push(Math.max(0, finished - changedAt));
    }
  } finally {
    await engine.stop();
  }
  return out;
}

describe('expect notices a change within the 50 ms overhead budget', () => {
  test('contains, when the element itself appears late', async () => {
    const measured = await lags('late-element', 'contains');
    expect(Math.max(...measured)).toBeLessThan(MAX_LAG_MS);
  });

  test('contains, when an existing element changes its text late', async () => {
    const measured = await lags('late-text', 'contains');
    expect(Math.max(...measured)).toBeLessThan(MAX_LAG_MS);
  });

  test('visible, when the element appears late', async () => {
    const measured = await lags('late-element', 'visible');
    expect(Math.max(...measured)).toBeLessThan(MAX_LAG_MS);
  });
});
