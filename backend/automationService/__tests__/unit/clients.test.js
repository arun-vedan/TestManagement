// The calls automationService makes to testRepoService and objectRepo forward
// the caller's own token and project, so scope and permissions apply there
// exactly as they would to the caller.

const { createClients, DownstreamError } = require('../../lib/clients');

const req = {
  headers: { authorization: 'Bearer user-token' },
  projectScope: { projectId: 7 },
  correlationId: 'corr-1'
};
const env = { testRepoService: 'testreposervice:3000', objectRepoService: 'objectrepo:3000' };

function fakeRequest(reply) {
  const calls = [];
  const request = async (config) => {
    calls.push(config);
    return reply(config);
  };
  return { calls, request };
}
const httpError = (status, data = {}) => Object.assign(new Error(`status ${status}`), { response: { status, data } });

describe('getTestCase', () => {
  test('asks testRepoService for the case in the caller project, with the caller token', async () => {
    const { calls, request } = fakeRequest(() => ({ status: 200, data: { data: [{ TestCaseId: 'TC-3', version: 4 }] } }));
    const tc = await createClients({ request, env }).getTestCase(req, 'TC-3');
    expect(tc).toEqual({ version: 4 });
    expect(calls).toEqual([
      expect.objectContaining({
        method: 'get',
        url: 'http://testreposervice:3000/api/v1/testrepo?TestCaseId=TC-3',
        headers: { Authorization: 'Bearer user-token', 'x-project-id': '7', 'x-correlation-id': 'corr-1' }
      })
    ]);
  });

  test('a case with no version field counts as version 1', async () => {
    const { request } = fakeRequest(() => ({ status: 200, data: { data: [{ TestCaseId: 'TC-3' }] } }));
    expect(await createClients({ request, env }).getTestCase(req, 'TC-3')).toEqual({ version: 1 });
  });

  test('only an exact id counts: TC-10 is not TC-1', async () => {
    const { request } = fakeRequest(() => ({ status: 200, data: { data: [{ TestCaseId: 'TC-10', version: 2 }] } }));
    expect(await createClients({ request, env }).getTestCase(req, 'TC-1')).toBeNull();
  });

  test('no match is null', async () => {
    const { request } = fakeRequest(() => ({ status: 200, data: { data: [] } }));
    expect(await createClients({ request, env }).getTestCase(req, 'TC-9')).toBeNull();
  });

  test('a 5xx or a network failure is a DownstreamError with 502', async () => {
    const down = createClients({ request: async () => { throw httpError(503); }, env });
    await expect(down.getTestCase(req, 'TC-1')).rejects.toMatchObject({ name: 'DownstreamError', service: 'testRepoService', status: 502 });
    const gone = createClients({ request: async () => { throw new Error('ECONNREFUSED'); }, env });
    await expect(gone.getTestCase(req, 'TC-1')).rejects.toBeInstanceOf(DownstreamError);
  });

  test('a 403 is passed on with its status', async () => {
    const c = createClients({ request: async () => { throw httpError(403, { error: 'Not a member' }); }, env });
    await expect(c.getTestCase(req, 'TC-1')).rejects.toMatchObject({ status: 403, message: 'Not a member' });
  });

  test('an unconfigured address is a DownstreamError, not a call to "undefined"', async () => {
    const { calls, request } = fakeRequest(() => ({}));
    await expect(createClients({ request, env: {} }).getTestCase(req, 'TC-1')).rejects.toMatchObject({ status: 502 });
    expect(calls).toHaveLength(0);
  });
});

describe('resolveElements', () => {
  test('posts the names to objectRepo and returns found and missing', async () => {
    const data = { elements: [{ name: 'Login.Email', locators: [{ strategy: 'label', value: 'Email' }] }], missing: ['Home.Banner'] };
    const { calls, request } = fakeRequest(() => ({ status: 200, data: { success: true, data } }));
    const out = await createClients({ request, env }).resolveElements(req, 'web-shop', ['Login.Email', 'Home.Banner']);
    expect(out).toEqual(data);
    expect(calls[0]).toMatchObject({
      method: 'post',
      url: 'http://objectrepo:3000/api/v1/objectrepo/elements/resolve',
      data: { application: 'web-shop', names: ['Login.Email', 'Home.Banner'] },
      headers: { Authorization: 'Bearer user-token', 'x-project-id': '7' }
    });
  });

  test('objectRepo down is a DownstreamError naming it', async () => {
    const c = createClients({ request: async () => { throw httpError(500); }, env });
    await expect(c.resolveElements(req, 'a', ['P.E'])).rejects.toMatchObject({ service: 'objectRepoService', status: 502 });
  });
});
