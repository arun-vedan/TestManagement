// Runner registration routes, through Express with real validation and the
// real service-core error handler. Only three things are stand-ins:
//   - Keycloak / project scope / authorize: stubs that record their order and
//     set what the real ones set (req.kauth, req.projectScope);
//   - persistence: an in-memory store holding real mongoose documents, so
//     schema validation and toJSON are the production ones;
//   - audit: a recorder.
// The live suites (../api.test.js, ../tenantIsolation.test.js) cover the same
// routes against the real stack through Kong.

const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const { errorHandler, roleCan } = require('@srckube/service-core');
const Runner = require('../../models/runner');
const { createRunnersRouter } = require('../../routes/runners');

function memoryRunnerStore() {
  const docs = [];
  const matches = (doc, filter) => Object.entries(filter).every(([k, v]) => doc[k] === v);
  return {
    docs,
    async create(fields) {
      const doc = new Runner(fields);
      await doc.validate();
      docs.push(doc);
      return doc;
    },
    find(filter) {
      const found = docs.filter((d) => matches(d, filter));
      return { sort: async () => [...found].sort((a, b) => a.id - b.id) };
    },
    async findOne(filter) {
      return docs.find((d) => matches(d, filter)) || null;
    },
    async findOneAndDelete(filter) {
      const i = docs.findIndex((d) => matches(d, filter));
      return i === -1 ? null : docs.splice(i, 1)[0];
    }
  };
}

function buildApp({ projectId = 7, role = 'admin' } = {}) {
  const order = [];
  const audits = [];
  const store = memoryRunnerStore();
  let seq = 0;
  const router = createRunnersRouter({
    protect: () => (req, res, next) => {
      order.push('protect');
      req.kauth = { grant: { access_token: { content: { sub: 'user-sub', preferred_username: 'ann' } } } };
      next();
    },
    scope: () => (req, res, next) => {
      order.push('scope');
      req.projectScope = { projectId, role, status: 'active', project: { id: projectId } };
      next();
    },
    authorizeFn: (action) => (req, res, next) => {
      order.push(`authorize:${action}`);
      if (!roleCan(role, action)) return res.status(403).json({ success: false, error: 'forbidden' });
      next();
    },
    Runner: store,
    nextSequence: async () => ++seq,
    auditFn: async (req, details) => {
      audits.push(details);
      return null;
    }
  });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/runners', router);
  app.use(errorHandler);
  return { app, order, audits, store };
}

const register = (app, body = { name: 'build-agent-1', kind: 'self-hosted', capabilities: ['browser:chromium', 'os:linux'] }) =>
  request(app).post('/api/v1/runners').send(body);

// service-core's errorHandler console.logs every error it handles.
let consoleLog;
beforeAll(() => {
  consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => consoleLog.mockRestore());

describe('POST /api/v1/runners — register a runner', () => {
  test('register returns token once', async () => {
    const { app, store } = buildApp();
    const resp = await register(app);
    expect(resp.status).toBe(201);
    expect(resp.body.success).toBe(true);
    expect(resp.body.registrationToken).toMatch(/^srk_rnr_[A-Za-z0-9_-]{43}$/);
    expect(resp.body.data).toMatchObject({
      runnerId: 'RNR-1',
      projectId: 7,
      name: 'build-agent-1',
      kind: 'self-hosted',
      capabilities: ['browser:chromium', 'os:linux'],
      status: 'registered',
      lastSeenAt: null,
      createdBy: 'user-sub',
      tokenPrefix: resp.body.registrationToken.slice(0, 12)
    });
    // Stored only as a SHA-256 hash.
    const stored = store.docs[0];
    expect(stored.tokenHash).toBe(crypto.createHash('sha256').update(resp.body.registrationToken).digest('hex'));
    expect(JSON.stringify(stored.toObject())).not.toContain(resp.body.registrationToken);
  });

  test('each registration gets a different token', async () => {
    const { app } = buildApp();
    const a = await register(app);
    const b = await register(app);
    expect(a.body.registrationToken).not.toBe(b.body.registrationToken);
    expect(b.body.data.runnerId).toBe('RNR-2');
  });

  test('projectId comes from scope, not body', async () => {
    const { app } = buildApp({ projectId: 7 });
    const resp = await register(app, { name: 'x', kind: 'local', projectId: 999, tokenHash: 'forged', status: 'online', runnerId: 'RNR-999' });
    expect(resp.status).toBe(201);
    expect(resp.body.data.projectId).toBe(7);
    expect(resp.body.data.status).toBe('registered');
    expect(resp.body.data.runnerId).toBe('RNR-1');
  });

  test('rejects bad capability with 400', async () => {
    const { app } = buildApp();
    const resp = await register(app, { name: 'x', kind: 'local', capabilities: ['Browser Chromium'] });
    expect(resp.status).toBe(400);
    expect(resp.body.success).toBe(false);
  });

  test('rejects a missing name and an unknown kind with 400', async () => {
    const { app } = buildApp();
    expect((await register(app, { kind: 'local' })).status).toBe(400);
    expect((await register(app, { name: 'x', kind: 'hosted' })).status).toBe(400);
  });

  test('rejects capabilities that are not a list of strings', async () => {
    const { app } = buildApp();
    expect((await register(app, { name: 'x', kind: 'local', capabilities: 'browser:chromium' })).status).toBe(400);
    expect((await register(app, { name: 'x', kind: 'local', capabilities: [{ $gt: '' }] })).status).toBe(400);
  });

  test('register writes an audit event without the token', async () => {
    const { app, audits } = buildApp();
    const resp = await register(app);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entityType: 'runner', entityId: 'RNR-1', action: 'create' });
    expect(JSON.stringify(audits[0])).not.toContain(resp.body.registrationToken);
    expect(JSON.stringify(audits[0])).not.toContain('tokenHash');
  });

  test('a viewer cannot register a runner', async () => {
    const { app } = buildApp({ role: 'viewer' });
    expect((await register(app)).status).toBe(403);
  });

  test('pool runners need manage_runners: managers can register one, contributors cannot (AM-06)', async () => {
    const contributor = buildApp({ role: 'contributor' });
    expect((await register(contributor.app)).status).toBe(403);
    const manager = buildApp({ role: 'manager' });
    const made = await register(manager.app);
    expect(made.status).toBe(201);
    expect(made.body.data.personal).toBe(false);
  });

  test('an author may register a personal local runner for recording, and delete only their own (RC-01)', async () => {
    const contributor = buildApp({ role: 'contributor' });
    const mine = await register(contributor.app, { name: "Asha's laptop", kind: 'local', capabilities: [] });
    expect(mine.status).toBe(201);
    expect(mine.body.data).toMatchObject({ kind: 'local', personal: true, createdBy: 'user-sub' });
    await contributor.store.create({ id: 90, runnerId: 'RNR-90', projectId: 7, name: 'pool', kind: 'self-hosted', capabilities: [], tokenHash: 'x', tokenPrefix: 'srk_rnr_x', createdBy: 'boss' });
    await contributor.store.create({ id: 91, runnerId: 'RNR-91', projectId: 7, name: "Ben's", kind: 'local', personal: true, capabilities: [], tokenHash: 'y', tokenPrefix: 'srk_rnr_y', createdBy: 'ben' });
    expect((await request(contributor.app).delete('/api/v1/runners/RNR-90')).status).toBe(403);
    expect((await request(contributor.app).delete('/api/v1/runners/RNR-91')).status).toBe(403);
    expect((await request(contributor.app).delete(`/api/v1/runners/${mine.body.data.runnerId}`)).status).toBe(200);
    const viewer = buildApp({ role: 'viewer' });
    expect((await register(viewer.app, { name: 'v', kind: 'local', capabilities: [] })).status).toBe(403);
  });
});

describe('GET and DELETE /api/v1/runners', () => {
  test('token never listed', async () => {
    const { app } = buildApp();
    const created = await register(app);
    const list = await request(app).get('/api/v1/runners');
    const one = await request(app).get('/api/v1/runners/RNR-1');
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ success: true, count: 1 });
    expect(one.status).toBe(200);
    for (const body of [list.body, one.body]) {
      const text = JSON.stringify(body);
      expect(text).not.toContain('tokenHash');
      expect(text).not.toContain('registrationToken');
      expect(text).not.toContain(created.body.registrationToken);
    }
  });

  test('list returns only the caller project, in id order', async () => {
    const { app, store } = buildApp({ projectId: 7 });
    await register(app, { name: 'b', kind: 'local' });
    await store.create({ id: 50, runnerId: 'RNR-50', projectId: 8, name: 'other', kind: 'local', tokenHash: 'f'.repeat(64), tokenPrefix: 'srk_rnr_zzzz' });
    await register(app, { name: 'c', kind: 'local' });
    const resp = await request(app).get('/api/v1/runners');
    expect(resp.body.data.map((r) => r.runnerId)).toEqual(['RNR-1', 'RNR-2']);
    resp.body.data.forEach((r) => expect(r.projectId).toBe(7));
  });

  test('GET one in another project is 404', async () => {
    const { app, store } = buildApp({ projectId: 7 });
    await store.create({ id: 50, runnerId: 'RNR-50', projectId: 8, name: 'other', kind: 'local', tokenHash: 'f'.repeat(64), tokenPrefix: 'srk_rnr_zzzz' });
    expect((await request(app).get('/api/v1/runners/RNR-50')).status).toBe(404);
    expect((await request(app).get('/api/v1/runners/not-an-id')).status).toBe(404);
  });

  test('DELETE deregisters within the project only, and is audited', async () => {
    const { app, store, audits } = buildApp({ projectId: 7 });
    await register(app);
    await store.create({ id: 50, runnerId: 'RNR-50', projectId: 8, name: 'other', kind: 'local', tokenHash: 'f'.repeat(64), tokenPrefix: 'srk_rnr_zzzz' });
    expect((await request(app).delete('/api/v1/runners/RNR-50')).status).toBe(404);
    const del = await request(app).delete('/api/v1/runners/RNR-1');
    expect(del.status).toBe(200);
    expect((await request(app).get('/api/v1/runners/RNR-1')).status).toBe(404);
    expect(store.docs.map((d) => d.runnerId)).toEqual(['RNR-50']);
    expect(audits[audits.length - 1]).toMatchObject({ entityType: 'runner', entityId: 'RNR-1', action: 'delete' });
  });

  test('every route mounts protect → scope → authorize', async () => {
    const cases = [
      ['get', '/api/v1/runners', 'read'],
      // RC-01: the route lets authors in; the controller keeps pool runners and
      // other people's runners to manage_runners (tested above).
      ['post', '/api/v1/runners', 'author_automation'],
      ['get', '/api/v1/runners/RNR-1', 'read'],
      ['delete', '/api/v1/runners/RNR-1', 'author_automation']
    ];
    for (const [method, url, action] of cases) {
      const { app, order } = buildApp();
      await request(app)[method](url).send({ name: 'x', kind: 'local' });
      expect(order).toEqual(['protect', 'scope', `authorize:${action}`]);
    }
  });
});
