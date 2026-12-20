const { createRbacProject } = require('../../shared/test-utils/rbacProject');

// AM-06 (GV-01), live through Kong: saving an automated-test version needs
// author_automation, which every role but viewer has. The recorder saves
// with the tester's own token, so this is the path a contributor records on.

jest.setTimeout(60000);

describe('automationService permissions (AM-06, live)', () => {
  let fx;
  let testCaseId;
  let testCaseMongoId;
  let version = 0;
  const spec = () => ({ spec: 'srckube/v1', testCase: testCaseId, application: 'am06-rbac', steps: [{ open: { url: '${env.baseUrl}/login' } }] });

  beforeAll(async () => {
    fx = await createRbacProject('auto', '/api/v1/automation/tests');
    const tc = await fx.owner.post('/api/v1/testrepo', { TestCaseSummary: 'AM-06 live permissions', TestCaseDescription: 'x' });
    expect(tc.status).toBe(201);
    testCaseId = tc.data.data.TestCaseId;
    testCaseMongoId = tc.data.data._id;
  });
  afterAll(async () => {
    if (!fx) return;
    if (testCaseMongoId) await fx.owner.delete(`/api/v1/testrepo/${testCaseMongoId}`);
    await fx.cleanup();
  });

  it.each([
    ['viewer', 403],
    ['contributor', 201],
    ['manager', 201],
    ['admin', 201]
  ])('%s saving a version gets %i', async (role, status) => {
    const resp = await fx.as[role].post(`/api/v1/automation/tests/${testCaseId}/versions`, { spec: spec(), baseVersion: version });
    expect(resp.status).toBe(status);
    if (status === 201) {
      version += 1;
      expect(resp.data.data.version).toBe(version);
    }
  });

  it('every role still reads the versions', async () => {
    for (const role of Object.keys(fx.as)) {
      const resp = await fx.as[role].get(`/api/v1/automation/tests/${testCaseId}/versions`);
      expect(resp.status).toBe(200);
      expect(resp.data.data).toHaveLength(3);
    }
  });
});
