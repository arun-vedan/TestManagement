// AM-16 / EX-03: the environment settings model and its validators, without a database.
const EnvironmentSettings = require('../../models/environmentSettings');
const {
  validateVariables,
  validateSecretName,
  validateSecretValue,
  secretContext,
  publicSettings,
  ENVIRONMENT_ID_RE
} = require('../../lib/environmentSettings');

const ENV_ID = '65a1b2c3d4e5f60718293a4b';
const at = new Date('2026-12-20T10:00:00Z');

describe('EnvironmentSettings model', () => {
  test('defaults: not protected, no variables, no secrets, revision 0', () => {
    const doc = new EnvironmentSettings({ projectId: 7, environmentId: ENV_ID, createdBy: 'u' });
    expect(doc.validateSync()).toBeUndefined();
    expect(doc.protected).toBe(false);
    expect(doc.variables).toHaveLength(0);
    expect(doc.secrets).toHaveLength(0);
    expect(doc.rev).toBe(0);
  });

  test('projectId and environmentId are required', () => {
    const errors = new EnvironmentSettings({}).validateSync().errors;
    expect(errors).toHaveProperty('projectId');
    expect(errors).toHaveProperty('environmentId');
  });

  test('toJSON never carries a secret value', () => {
    const doc = new EnvironmentSettings({
      projectId: 7,
      environmentId: ENV_ID,
      secrets: [{ name: 'loginPassword', value: 'enc:v1:k1:a:b:c', updatedAt: at, updatedBy: 'u' }]
    });
    const json = JSON.stringify(doc.toJSON());
    expect(json).not.toContain('enc:v1');
    expect(doc.toJSON().secrets).toEqual([{ name: 'loginPassword', updatedAt: at, updatedBy: 'u' }]);
  });
});

describe('validators', () => {
  test('variables: a list of named text values', () => {
    expect(validateVariables([{ name: 'region', value: 'eu' }, { name: 'api.host', value: 'h' }])).toBeNull();
    expect(validateVariables('x')).toMatch(/list/);
    expect(validateVariables([{ name: '1bad', value: 'x' }])).toMatch(/name/);
    expect(validateVariables([{ name: 'a', value: 3 }])).toMatch(/text/);
    expect(validateVariables([{ name: 'a', value: 'x'.repeat(2001) }])).toMatch(/2000/);
    expect(validateVariables([{ name: 'a', value: '1' }, { name: 'a', value: '2' }])).toMatch(/repeated/);
    expect(validateVariables(Array.from({ length: 101 }, (_, i) => ({ name: `v${i}`, value: '' })))).toMatch(/100/);
  });

  test('baseUrl is reserved: it comes from the environment URL', () => {
    expect(validateVariables([{ name: 'baseUrl', value: 'https://x' }])).toMatch(/baseUrl/);
  });

  test('secret names and values', () => {
    expect(validateSecretName('loginPassword')).toBeNull();
    expect(validateSecretName('db.password')).toBeNull();
    expect(validateSecretName('-x')).toMatch(/name/);
    expect(validateSecretName('a'.repeat(65))).toMatch(/name/);
    expect(validateSecretValue('pw')).toBeNull();
    expect(validateSecretValue('')).toMatch(/1/);
    expect(validateSecretValue(5)).toMatch(/text/);
    expect(validateSecretValue('x'.repeat(4001))).toMatch(/4000/);
  });

  test('a validation message never repeats the value it refused', () => {
    expect(validateSecretValue('s3cret'.repeat(1000))).not.toContain('s3cret');
    expect(validateVariables([{ name: 'a', value: 'leak'.repeat(600) }])).not.toContain('leak');
  });

  test('environment ids are releaseService ObjectIds', () => {
    expect(ENVIRONMENT_ID_RE.test(ENV_ID)).toBe(true);
    expect(ENVIRONMENT_ID_RE.test('12')).toBe(false);
  });

  test('the encryption context binds project, environment and name', () => {
    expect(secretContext(7, ENV_ID, 'loginPassword')).toBe(`orchestrator:project:7:environment:${ENV_ID}:secret:loginPassword`);
  });

  test('publicSettings gives defaults for an environment with none, and never values', () => {
    expect(publicSettings(null, ENV_ID)).toEqual({ environmentId: ENV_ID, protected: false, confirmedUrl: null, variables: [], secrets: [] });
    const doc = new EnvironmentSettings({
      projectId: 7,
      environmentId: ENV_ID,
      protected: true,
      url: 'https://prod.example',
      variables: [{ name: 'region', value: 'eu' }],
      secrets: [{ name: 'pw', value: 'enc:v1:x', updatedAt: at, updatedBy: 'u' }]
    });
    expect(publicSettings(doc, ENV_ID)).toEqual({
      environmentId: ENV_ID,
      protected: true,
      confirmedUrl: 'https://prod.example',
      variables: [{ name: 'region', value: 'eu' }],
      secrets: [{ name: 'pw', updatedAt: at, updatedBy: 'u' }]
    });
  });
});
