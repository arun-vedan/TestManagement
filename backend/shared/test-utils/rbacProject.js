const axios = require('axios');
const { getServiceToken } = require('./getServiceToken');
const { createTestPersona } = require('./keycloakTestPersona');
const { trackProject, trackOrganization, purgeTrackedFixtures } = require('./fixtureCleanup');

// AM-06: a throwaway organization and project with one real Keycloak user in
// each project role, for live permission suites through Kong. Modelled on
// releaseService/__tests__/rbacMatrix.test.js's setup.
//
// Each persona's first read must answer 200 (retried briefly) before any suite
// asserts. That proves the persona is a member and that Kong routes the
// service, so a later 403 comes from authorize() and the role table. Personas
// are added to the project before their first request, so requireProjectScope()'s
// per-(user, project) cache never holds a negative entry for them.

const ROLES = ['admin', 'manager', 'contributor', 'viewer'];
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:8000';

async function warm(client, url) {
  let resp;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    resp = await client.get(url);
    if (resp.status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`A persona could not read ${url}: ${resp.status}`);
}

/**
 * @param {string} label short, used in the org and project keys
 * @param {string} warmUrl a read route of the service under test
 * @returns {Promise<{ projectId: number, owner: import('axios').AxiosInstance,
 *   as: Record<'admin'|'manager'|'contributor'|'viewer', import('axios').AxiosInstance>,
 *   cleanup: () => Promise<void> }>}
 */
async function createRbacProject(label, warmUrl) {
  const runId = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
  const serviceToken = await getServiceToken();
  const users = axios.create({ baseURL: BASE_URL, headers: { Authorization: `Bearer ${serviceToken}` }, validateStatus: () => true });
  const personas = [];
  let orgId;
  let projectMongoId;

  const cleanup = async () => {
    for (const p of personas) await p.cleanup().catch(() => undefined);
    if (projectMongoId) await users.delete(`/api/v1/projects/${projectMongoId}`).catch(() => undefined);
    if (orgId) await users.delete(`/api/v1/organizations/${orgId}`).catch(() => undefined);
    purgeTrackedFixtures();
  };

  try {
    const org = await users.post('/api/v1/organizations', { name: `${label} rbac org ${runId}`, key: `${label}-rbac-org-${runId}` });
    if (org.status !== 201) throw new Error(`Creating the organization answered ${org.status}`);
    orgId = org.data.data._id;
    trackOrganization(orgId);
    const project = await users.post('/api/v1/projects', { name: `${label} rbac project ${runId}`, key: `${label}-rbac-${runId}`, organizationId: orgId });
    if (project.status !== 201) throw new Error(`Creating the project answered ${project.status}`);
    const projectId = project.data.data.id;
    projectMongoId = project.data.data._id;
    trackProject(projectId);
    trackProject(projectMongoId);

    const scoped = (token) =>
      axios.create({ baseURL: BASE_URL, headers: { Authorization: `Bearer ${token}`, 'X-Project-Id': String(projectId) }, validateStatus: () => true });
    const as = {};
    for (const role of ROLES) {
      const persona = await createTestPersona(`am06-${role}`);
      personas.push(persona);
      const added = await users.post(`/api/v1/projects/${projectMongoId}/members`, { userId: persona.userId, role });
      if (added.status !== 200) throw new Error(`Adding the ${role} answered ${added.status}`);
      as[role] = scoped(await persona.getToken());
    }
    for (const role of ROLES) await warm(as[role], warmUrl);
    return { projectId, owner: scoped(serviceToken), as, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

module.exports = { createRbacProject, ROLES };
