const axios = require('axios');
const path = require('path');
const { createTestPersona } = require('../../shared/test-utils/keycloakTestPersona');
const { trackProject, trackOrganization, purgeTrackedFixtures } = require('../../shared/test-utils/fixtureCleanup');

require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

// GET/PUT /api/v1/users/me: the backend of the profile page. Name is editable,
// email is read-only. Black-box over Kong against the live containers.
//
// Names are written through Keycloak's Account REST API with the caller's own
// token, so no service account gains a realm-wide write role.

const KONG_URL = process.env.TEST_KONG_URL || 'http://localhost:8000';
const runId = Date.now();

const asPersona = async (persona) =>
  axios.create({
    baseURL: KONG_URL,
    headers: { Authorization: `Bearer ${await persona.getToken()}` },
    validateStatus: () => true
  });

describe('users/me profile', () => {
  let persona;
  let client;
  let orgId;
  let projectId;
  let projectMongoId;

  beforeAll(async () => {
    persona = await createTestPersona('me');
    client = await asPersona(persona);

    const org = await client.post('/api/v1/organizations', {
      name: `me org ${runId}`,
      key: `me-org-${runId}`
    });
    expect(org.status).toBe(201);
    orgId = org.data.data._id;
    trackOrganization(orgId);

    const proj = await client.post('/api/v1/projects', {
      name: `me project ${runId}`,
      key: `me${String(runId).slice(-6)}`,
      organizationId: orgId
    });
    expect(proj.status).toBe(201);
    projectId = proj.data.data.id;
    projectMongoId = proj.data.data._id;
    trackProject(projectId);
  }, 60000);

  afterAll(async () => {
    if (persona) await persona.cleanup();
    purgeTrackedFixtures();
  });

  it("GET returns the persona's email and its project with role admin", async () => {
    const resp = await client.get('/api/v1/users/me');
    expect(resp.status).toBe(200);
    const me = resp.data.data;
    expect(me.id).toBe(persona.sub);
    expect(me.username).toBe(persona.username);
    expect(me.email).toBe(persona.email);
    expect(me.emailVerified).toBe(true);
    expect(me.projects).toEqual([
      expect.objectContaining({ id: projectId, _id: projectMongoId, organizationId: orgId, role: 'admin' })
    ]);
    expect(me.organizations).toEqual([expect.objectContaining({ _id: orgId, role: 'org_admin' })]);
  }, 30000);

  it('PUT updates names; a following GET returns them', async () => {
    const put = await client.put('/api/v1/users/me', { firstName: '  Ada ', lastName: 'Lovelace' });
    expect(put.status).toBe(200);
    expect(put.data.data.firstName).toBe('Ada');
    expect(put.data.data.lastName).toBe('Lovelace');
    expect(put.data.data.email).toBe(persona.email);

    // A fresh token, since the old one's claims are stale until refresh.
    const fresh = await asPersona(persona);
    const get = await fresh.get('/api/v1/users/me');
    expect(get.status).toBe(200);
    expect(get.data.data.firstName).toBe('Ada');
    expect(get.data.data.lastName).toBe('Lovelace');
  }, 60000);

  it('PUT ignores email: email unchanged after PUT { email: x@evil.invalid, firstName: A }', async () => {
    const put = await client.put('/api/v1/users/me', { email: 'x@evil.invalid', firstName: 'A', lastName: 'B' });
    expect(put.status).toBe(200);
    expect(put.data.data.email).toBe(persona.email);

    const fresh = await asPersona(persona);
    const get = await fresh.get('/api/v1/users/me');
    expect(get.data.data.email).toBe(persona.email);
    expect(get.data.data.firstName).toBe('A');
  }, 60000);

  it('PUT rejects an empty firstName with 400', async () => {
    const blank = await client.put('/api/v1/users/me', { firstName: '   ', lastName: 'x' });
    expect(blank.status).toBe(400);
    const tooLong = await client.put('/api/v1/users/me', { firstName: 'a'.repeat(101) });
    expect(tooLong.status).toBe(400);
  }, 30000);

  it('PUT without a lastName is refused locally with 400', async () => {
    // The realm's user profile requires lastName; we validate before Keycloak.
    const resp = await client.put('/api/v1/users/me', { firstName: 'A' });
    expect(resp.status).toBe(400);
    expect(resp.data.error).toMatch(/lastName is required/);
    const blank = await client.put('/api/v1/users/me', { firstName: 'A', lastName: '  ' });
    expect(blank.status).toBe(400);
    expect(blank.data.error).toMatch(/lastName must be 1-100/);
  }, 30000);

  it('PUT a name Keycloak rejects is 400, not 502', async () => {
    const resp = await client.put('/api/v1/users/me', { firstName: 'a<b', lastName: 'x' });
    expect(resp.status).toBe(400);
    expect(resp.data.error).toMatch(/identity provider/);
  }, 30000);

  it("PUT invalidates the identity cache: a co-member's GET /users/kcUser?id=<sub> returns the new firstName immediately", async () => {
    const coMember = await createTestPersona('me-comember');
    try {
      const add = await client.post(`/api/v1/projects/${projectMongoId}/members`, {
        userId: coMember.sub,
        role: 'contributor'
      });
      expect(add.status).toBe(200);
      const coClient = await asPersona(coMember);

      // Prime the cache with the current name.
      const before = await coClient.get(`/api/v1/users/kcUser?id=${persona.sub}`);
      expect(before.status).toBe(200);

      const newName = `Grace${runId}`;
      const put = await client.put('/api/v1/users/me', { firstName: newName, lastName: 'Hopper' });
      expect(put.status).toBe(200);

      const after = await coClient.get(`/api/v1/users/kcUser?id=${persona.sub}`);
      expect(after.status).toBe(200);
      expect(after.data.data.firstName).toBe(newName);
    } finally {
      await coMember.cleanup();
    }
  }, 90000);
});
