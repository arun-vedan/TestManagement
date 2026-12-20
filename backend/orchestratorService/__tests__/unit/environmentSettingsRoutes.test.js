// AM-16 / EX-03: the routes for an environment's variables, protection and
// secrets. Real role table (stubAuth decides with roleCan), memory store, a
// real key ring set for this process.
process.env.CREDENTIAL_KEYS = `t1:${Buffer.alloc(32, 7).toString('base64')}`;
process.env.CREDENTIAL_ACTIVE_KEY_ID = 't1';

const express = require('express');
const request = require('supertest');
const { errorHandler, applyStandardSecurity, encryptSecret, decryptSecret } = require('@srckube/service-core');
const EnvironmentSettings = require('../../models/environmentSettings');
const { createEnvironmentSettingsRouter, RUN_ENVIRONMENTS_PATH, XSS_EXEMPT_PATHS } = require('../../routes/environmentSettings');
const { secretContext } = require('../../lib/environmentSettings');
const { DownstreamError } = require('../../lib/clients');
const { memoryStore } = require('../../../shared/test-utils/memoryStore');
const { stubAuth } = require('../../../shared/test-utils/stubAuth');

const ENV_ID = '65a1b2c3d4e5f60718293a4b';
const OTHER_ID = '65a1b2c3d4e5f60718293a4c';
const BASE = '/api/v1/run-environments';
const SECRET = 'pa<ss "word" & more';

function buildApp({ role = 'admin', store = memoryStore(EnvironmentSettings, { unique: [['projectId', 'environmentId']] }), crypto, known = [ENV_ID], security = false } = {}) {
  const auth = stubAuth({ projectId: 7, role });
  const audits = [];
  const clients = {
    async getEnvironment(req, id) {
      if (id === 'downstream') throw new DownstreamError('releaseService', 502);
      return known.includes(id) ? { id, name: id === ENV_ID ? 'Staging' : 'Other', url: 'https://staging.example' } : null;
    }
  };
  const app = express();
  app.use(express.json());
  if (security) applyStandardSecurity(app, { xssExemptPaths: XSS_EXEMPT_PATHS });
  app.use(
    RUN_ENVIRONMENTS_PATH,
    createEnvironmentSettingsRouter({
      ...auth,
      EnvironmentSettings: store,
      clients,
      auditFn: async (req, details) => void audits.push(details),
      crypto: crypto || { encryptSecret, decryptSecret }
    })
  );
  app.use(errorHandler);
  return { app, store, audits, order: auth.order };
}

const putSettings = (app, body, id = ENV_ID) => request(app).put(`${BASE}/${id}`).send(body);
const putSecret = (app, name, value, id = ENV_ID) => request(app).put(`${BASE}/${id}/secrets/${name}`).send({ value });

describe('route order and actions', () => {
  test('every route runs protect → scope → authorize(action)', async () => {
    const cases = [
      ['get', BASE, 'read'],
      ['get', `${BASE}/${ENV_ID}`, 'read'],
      ['put', `${BASE}/${ENV_ID}`, 'author_automation'],
      ['put', `${BASE}/${ENV_ID}/secrets/pw`, 'manage_secrets'],
      ['delete', `${BASE}/${ENV_ID}/secrets/pw`, 'manage_secrets']
    ];
    for (const [method, url, action] of cases) {
      const { app, order } = buildApp();
      await request(app)[method](url).send({ value: 'x' });
      expect(order).toEqual(['protect', 'scope', `authorize:${action}`]);
    }
  });

  test('anything else under the prefix is 404 (it never reaches another router)', async () => {
    const { app } = buildApp();
    expect((await request(app).post(`${BASE}/${ENV_ID}/nope`)).status).toBe(404);
  });
});

describe('reading', () => {
  test('an environment with no settings reads as the defaults', async () => {
    const { app } = buildApp({ role: 'viewer' });
    const resp = await request(app).get(`${BASE}/${ENV_ID}`);
    expect(resp.status).toBe(200);
    expect(resp.body.data).toEqual({ environmentId: ENV_ID, protected: false, confirmedUrl: null, variables: [], secrets: [] });
  });

  test('a malformed environment id is 404', async () => {
    const { app } = buildApp();
    expect((await request(app).get(`${BASE}/12`)).status).toBe(404);
    expect((await putSettings(app, { variables: [] }, '12')).status).toBe(404);
  });
});

describe('variables and protection', () => {
  test('a contributor sets variables; a viewer cannot', async () => {
    const { app, audits } = buildApp({ role: 'contributor' });
    const resp = await putSettings(app, { variables: [{ name: 'region', value: 'eu' }, { name: 'api.host', value: 'h' }] });
    expect(resp.status).toBe(200);
    expect(resp.body.data.variables).toEqual([{ name: 'region', value: 'eu' }, { name: 'api.host', value: 'h' }]);
    expect(audits[0]).toMatchObject({ entityType: 'environment-settings', entityId: ENV_ID, action: 'update' });
    expect((await putSettings(buildApp({ role: 'viewer' }).app, { variables: [] })).status).toBe(403);
  });

  test('changing protection needs manage_secrets', async () => {
    const contributor = buildApp({ role: 'contributor' });
    const refused = await putSettings(contributor.app, { protected: true });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/manage_secrets/);
    expect(contributor.store.docs).toHaveLength(0);
    const admin = buildApp({ role: 'admin' });
    expect((await putSettings(admin.app, { protected: true })).body.data.protected).toBe(true);
  });

  test('a protected environment’s variables need run_protected_environments', async () => {
    const store = memoryStore(EnvironmentSettings, { unique: [['projectId', 'environmentId']] });
    await putSettings(buildApp({ role: 'admin', store }).app, { protected: true });
    const refused = await putSettings(buildApp({ role: 'contributor', store }).app, { variables: [{ name: 'a', value: 'b' }] });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/run_protected_environments/);
    expect((await putSettings(buildApp({ role: 'manager', store }).app, { variables: [{ name: 'a', value: 'b' }] })).status).toBe(200);
  });

  test('an unknown environment is 404; bad input is 400', async () => {
    const { app } = buildApp();
    expect((await putSettings(app, { variables: [] }, OTHER_ID)).status).toBe(404);
    expect((await putSettings(app, {})).status).toBe(400);
    expect((await putSettings(app, { protected: 'yes' })).status).toBe(400);
    expect((await putSettings(app, { variables: [{ name: 'baseUrl', value: 'x' }] })).status).toBe(400);
  });
});

describe('a protected environment pins its URL (review fix)', () => {
  test('protecting records the URL releaseService has now', async () => {
    const { app } = buildApp();
    const resp = await putSettings(app, { protected: true });
    expect(resp.body.data.confirmedUrl).toBe('https://staging.example');
  });

  test('confirming the URL again needs run_protected_environments, and a protected environment', async () => {
    const store = memoryStore(EnvironmentSettings, { unique: [['projectId', 'environmentId']] });
    expect((await putSettings(buildApp({ store }).app, { confirmUrl: true })).status).toBe(400);
    await putSettings(buildApp({ store }).app, { protected: true });
    const refused = await putSettings(buildApp({ role: 'contributor', store }).app, { confirmUrl: true });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/run_protected_environments/);
    expect((await putSettings(buildApp({ role: 'manager', store }).app, { confirmUrl: true })).body.data.confirmedUrl).toBe('https://staging.example');
  });

  test('a settings change is audited with before and after, not a summary that would replace them', async () => {
    const { app, audits } = buildApp();
    await putSettings(app, { protected: true });
    expect(audits[0].summary).toBeUndefined();
    expect(audits[0].before).toBeNull();
    expect(audits[0].after).toMatchObject({ protected: true });
  });
});

describe('secrets', () => {
  test('a manager cannot set a secret; an admin can, and it is sealed, never echoed or audited', async () => {
    expect((await putSecret(buildApp({ role: 'manager' }).app, 'pw', SECRET)).status).toBe(403);
    const { app, store, audits } = buildApp({ role: 'admin' });
    const resp = await putSecret(app, 'loginPassword', SECRET);
    expect(resp.status).toBe(200);
    expect(resp.body.data.secrets).toEqual([{ name: 'loginPassword', updatedAt: expect.any(String), updatedBy: 'user-sub' }]);
    const stored = store.docs[0].secrets[0].value;
    expect(stored.startsWith('enc:v1:t1:')).toBe(true);
    expect(decryptSecret(stored, secretContext(7, ENV_ID, 'loginPassword'))).toBe(SECRET);
    const everything = JSON.stringify([resp.body, audits, store.docs.map((d) => d.toJSON())]);
    expect(everything).not.toContain('pa<ss');
    expect(audits[0]).toMatchObject({ action: 'secret-set', summary: expect.stringContaining('loginPassword') });
    expect((await request(app).get(`${BASE}/${ENV_ID}`)).text).not.toContain('pa<ss');
  });

  test('"<" in a secret survives the real security stack (route exempt from xss-clean)', async () => {
    const { app, store } = buildApp({ role: 'admin', security: true });
    expect((await putSecret(app, 'pw', SECRET)).status).toBe(200);
    expect(decryptSecret(store.docs[0].secrets[0].value, secretContext(7, ENV_ID, 'pw'))).toBe(SECRET);
    expect((await putSettings(app, { variables: [{ name: 'q', value: '//td[price<10]' }] })).body.data.variables[0].value).toBe('//td[price<10]');
  });

  test('setting again replaces; delete removes; deleting again is 404', async () => {
    const { app, store } = buildApp();
    await putSecret(app, 'pw', 'one');
    await putSecret(app, 'pw', 'two');
    expect(store.docs[0].secrets).toHaveLength(1);
    expect(decryptSecret(store.docs[0].secrets[0].value, secretContext(7, ENV_ID, 'pw'))).toBe('two');
    expect((await request(app).delete(`${BASE}/${ENV_ID}/secrets/pw`)).status).toBe(200);
    expect(store.docs[0].secrets).toHaveLength(0);
    expect((await request(app).delete(`${BASE}/${ENV_ID}/secrets/pw`)).status).toBe(404);
  });

  test('a bad name or value is 400 and the message never repeats the value', async () => {
    const { app } = buildApp();
    const bad = await putSecret(app, '-bad', 'hunter2');
    expect(bad.status).toBe(400);
    expect(bad.text).not.toContain('hunter2');
    expect((await putSecret(app, 'pw', '')).status).toBe(400);
  });

  test('no key ring configured: 500 with a fixed message, no detail', async () => {
    const crypto = {
      encryptSecret() {
        throw new Error('Credential encryption is misconfigured: CREDENTIAL_KEYS is not set (WP-140; see service-core README.md).');
      },
      decryptSecret
    };
    const resp = await putSecret(buildApp({ crypto }).app, 'pw', 'hunter2');
    expect(resp.status).toBe(500);
    expect(resp.body.error).toBe('Secret storage is not configured on this server');
    expect(resp.text).not.toContain('hunter2');
  });

  test('secrets set at the same time all survive: a stale read retries instead of overwriting', async () => {
    // Mongo hands each request its own copy of the document, so parallel
    // requests can all read the same revision. The memory store hands back the
    // live document; this wrapper hands back snapshots, as Mongo would.
    const base = memoryStore(EnvironmentSettings, { unique: [['projectId', 'environmentId']] });
    // The delay lets every request read before any of them writes.
    const store = {
      ...base,
      findOne: (f) =>
        base.findOne(f).then(async (d) => {
          const snapshot = d && new EnvironmentSettings(d.toObject());
          await new Promise((r) => setTimeout(r, 20));
          return snapshot;
        })
    };
    const { app } = buildApp({ store });
    await putSecret(app, 'first', '0');
    await Promise.all([putSecret(app, 'a', '1'), putSecret(app, 'b', '2'), putSecret(app, 'c', '3')]);
    expect(base.docs).toHaveLength(1);
    expect(Array.from(base.docs[0].secrets, (s) => s.name).sort()).toEqual(['a', 'b', 'c', 'first']);
  });

  test('list shows every environment of the project, without values', async () => {
    const { app } = buildApp({ known: [ENV_ID, OTHER_ID] });
    await putSecret(app, 'pw', 'hunter2');
    await putSettings(app, { variables: [{ name: 'r', value: 'x' }] }, OTHER_ID);
    const resp = await request(app).get(BASE);
    expect(resp.body.data.map((e) => e.environmentId).sort()).toEqual([ENV_ID, OTHER_ID]);
    expect(resp.text).not.toContain('hunter2');
    expect(resp.text).not.toContain('enc:v1');
  });
});
