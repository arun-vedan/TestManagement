const { createRbacProject } = require('../../shared/test-utils/rbacProject');

// AM-06 (GV-01), live through Kong: creating and changing an element needs
// author_automation (every role but viewer). Deleting one still needs delete
// (managers and admins), because other tests may use the element.

jest.setTimeout(60000);

const BASE = '/api/v1/objectrepo/elements';
const APP = `am06-rbac-${Date.now()}`;

describe('objectRepo permissions (AM-06, live)', () => {
  let fx;
  const element = (name) => ({ application: APP, page: 'Login', name, locators: [{ strategy: 'label', value: name }] });

  beforeAll(async () => {
    fx = await createRbacProject('or', `${BASE}?application=${APP}`);
  });
  afterAll(async () => {
    if (!fx) return;
    const all = await fx.owner.get(`${BASE}?application=${APP}`);
    for (const e of all.data.data || []) await fx.owner.delete(`${BASE}/${e.elementId}`);
    await fx.cleanup();
  });

  it.each([
    ['viewer', 403],
    ['contributor', 201],
    ['manager', 201],
    ['admin', 201]
  ])('%s creating an element gets %i', async (role, status) => {
    expect((await fx.as[role].post(BASE, element(`By${role}`))).status).toBe(status);
  });

  it.each([
    ['viewer', 403],
    ['contributor', 200],
    ['manager', 200],
    ['admin', 200]
  ])('%s changing an element gets %i', async (role, status) => {
    const made = await fx.owner.post(BASE, element(`Change${role}`));
    expect(made.status).toBe(201);
    const resp = await fx.as[role].put(`${BASE}/${made.data.data.elementId}`, { locators: [{ strategy: 'text', value: 'Changed' }] });
    expect(resp.status).toBe(status);
  });

  it.each([
    ['viewer', 403],
    ['contributor', 403],
    ['manager', 200],
    ['admin', 200]
  ])('%s deleting an element gets %i', async (role, status) => {
    const made = await fx.owner.post(BASE, element(`Delete${role}`));
    expect(made.status).toBe(201);
    expect((await fx.as[role].delete(`${BASE}/${made.data.data.elementId}`)).status).toBe(status);
  });
});
