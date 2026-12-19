import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

// The package's main and types must point at what `npm run build` emits, so
// the agent and runners can depend on it (deferred review point from Phase 0).
jest.setTimeout(120_000);

const root = path.resolve(__dirname, '..');

test('the built package loads through its main entry and ships its types', () => {
  execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'pipe' });
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  expect(fs.existsSync(path.join(root, pkg.types))).toBe(true);
  const out = execFileSync('node', ['-e', "const e = require('./'); console.log(typeof e.runSpec, typeof e.PlaywrightEngine, e.MASK)"], { cwd: root }).toString().trim();
  expect(out).toBe('function function ••••');
});
