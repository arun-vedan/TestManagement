import { envSecrets, secretEnvName, layeredSecrets } from '../src/secrets';

test('a secret name maps to an upper-case SRCKUBE_SECRET_ variable', () => {
  expect(secretEnvName('loginPassword')).toBe('SRCKUBE_SECRET_LOGINPASSWORD');
  expect(secretEnvName('db.pass-word')).toBe('SRCKUBE_SECRET_DB_PASS_WORD');
});

test('envSecrets reads them from the environment, undefined when missing', () => {
  const secrets = envSecrets({ SRCKUBE_SECRET_LOGINPASSWORD: 'pw-123' });
  expect(secrets('loginPassword')).toBe('pw-123');
  expect(secrets('other')).toBeUndefined();
});

test('layeredSecrets: the environment’s value wins; the local one fills a gap (AM-16)', () => {
  const secrets = layeredSecrets({ loginPassword: 'from-env' }, envSecrets({ SRCKUBE_SECRET_LOGINPASSWORD: 'local', SRCKUBE_SECRET_OTHER: 'local-other' }));
  expect(secrets('loginPassword')).toBe('from-env');
  expect(secrets('other')).toBe('local-other');
  expect(secrets('missing')).toBeUndefined();
});
