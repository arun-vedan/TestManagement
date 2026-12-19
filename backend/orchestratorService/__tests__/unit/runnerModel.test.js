// Runner schema, checked without a database (validateSync / toJSON need none).
const Runner = require('../../models/runner');

const valid = () => ({
  id: 1,
  runnerId: 'RNR-1',
  projectId: 7,
  name: 'build-agent-1',
  kind: 'self-hosted',
  capabilities: ['browser:chromium', 'os:linux'],
  tokenHash: 'a'.repeat(64),
  tokenPrefix: 'srk_rnr_abcd',
  createdBy: 'user-sub'
});

describe('Runner model (AM-05)', () => {
  test('a complete runner is valid and defaults to registered', () => {
    const r = new Runner(valid());
    expect(r.validateSync()).toBeUndefined();
    expect(r.status).toBe('registered');
    expect(r.lastSeenAt).toBeNull();
  });

  test('projectId is required (every collection carries it)', () => {
    const doc = valid();
    delete doc.projectId;
    expect(new Runner(doc).validateSync().errors).toHaveProperty('projectId');
  });

  test('projectId is indexed', () => {
    expect(Runner.schema.path('projectId').options.index).toBe(true);
  });

  test('kind must be local or self-hosted', () => {
    expect(new Runner({ ...valid(), kind: 'hosted' }).validateSync().errors).toHaveProperty('kind');
  });

  test('rejects bad capability', () => {
    const err = new Runner({ ...valid(), capabilities: ['Browser Chromium'] }).validateSync();
    expect(err.errors).toHaveProperty(['capabilities.0']);
  });

  test('rejects more than 32 capabilities', () => {
    const caps = Array.from({ length: 33 }, (_, i) => `cap${i}`);
    expect(new Runner({ ...valid(), capabilities: caps }).validateSync().errors).toHaveProperty('capabilities');
  });

  test('rejects a name over 100 characters', () => {
    expect(new Runner({ ...valid(), name: 'x'.repeat(101) }).validateSync().errors).toHaveProperty('name');
  });

  test('tokenHash is never selected by default and never serialised', () => {
    expect(Runner.schema.path('tokenHash').options.select).toBe(false);
    const json = new Runner(valid()).toJSON();
    expect(json).not.toHaveProperty('tokenHash');
    expect(json.tokenPrefix).toBe('srk_rnr_abcd');
  });
});
