// The calls the orchestrator makes when a stored test is queued forward the
// caller's own token and project, so automationService and objectRepo apply
// scope and permissions exactly as they would to the caller.

const { createClients, DownstreamError } = require('../../lib/clients');

const req = { headers: { authorization: 'Bearer user-token' }, projectScope: { projectId: 7 }, correlationId: 'corr-1' };
const env = { automationService: 'automationservice:3000', objectRepoService: 'objectrepo:3000' };
const httpError = (status, data = {}) => Object.assign(new Error(`status ${status}`), { response: { status, data } });

function fakeRequest(reply) {
  const calls = [];
  return { calls, request: async (config) => (calls.push(config), reply(config)) };
}

describe('getTestVersion', () => {
  test('reads the latest version from automationService with the caller token', async () => {
    const version = { testCaseId: 'TC-3', version: 2, spec: { steps: [] } };
    const { calls, request } = fakeRequest(() => ({ status: 200, data: { data: version } }));
    expect(await createClients({ request, env }).getTestVersion(req, 'TC-3')).toEqual({ version: 2, spec: { steps: [] } });
    expect(calls[0]).toMatchObject({
      method: 'get',
      url: 'http://automationservice:3000/api/v1/automation/tests/TC-3',
      headers: { Authorization: 'Bearer user-token', 'x-project-id': '7', 'x-correlation-id': 'corr-1' }
    });
  });

  test('reads a given version', async () => {
    const { calls, request } = fakeRequest(() => ({ status: 200, data: { data: { version: 1, spec: {} } } }));
    await createClients({ request, env }).getTestVersion(req, 'TC-3', 1);
    expect(calls[0].url).toBe('http://automationservice:3000/api/v1/automation/tests/TC-3/versions/1');
  });

  test('404 is null', async () => {
    const c = createClients({ request: async () => { throw httpError(404); }, env });
    expect(await c.getTestVersion(req, 'TC-9')).toBeNull();
  });

  test('5xx, network failure and a missing address are 502 naming automationService', async () => {
    await expect(createClients({ request: async () => { throw httpError(500); }, env }).getTestVersion(req, 'TC-1')).rejects.toMatchObject({ service: 'automationService', status: 502, message: 'Could not reach automationService' });
    await expect(createClients({ request: async () => { throw new Error('ECONNREFUSED'); }, env }).getTestVersion(req, 'TC-1')).rejects.toBeInstanceOf(DownstreamError);
    await expect(createClients({ request: async () => ({}), env: {} }).getTestVersion(req, 'TC-1')).rejects.toMatchObject({ status: 502 });
  });

  test('401 and 403 are passed on', async () => {
    const c = createClients({ request: async () => { throw httpError(403, { error: 'Not allowed' }); }, env });
    await expect(c.getTestVersion(req, 'TC-1')).rejects.toMatchObject({ status: 403, message: 'Not allowed' });
  });
});

describe('resolveElements', () => {
  test('posts the names to objectRepo', async () => {
    const data = { elements: [], missing: ['Login.Email'] };
    const { calls, request } = fakeRequest(() => ({ status: 200, data: { data } }));
    expect(await createClients({ request, env }).resolveElements(req, 'web-shop', ['Login.Email'])).toEqual(data);
    expect(calls[0]).toMatchObject({ method: 'post', url: 'http://objectrepo:3000/api/v1/objectrepo/elements/resolve', data: { application: 'web-shop', names: ['Login.Email'] } });
  });

  test('a 404 from objectRepo is a failure to reach it, not "no elements"', async () => {
    const c = createClients({ request: async () => { throw httpError(404); }, env });
    await expect(c.resolveElements(req, 'a', ['P.E'])).rejects.toMatchObject({ service: 'objectRepoService', status: 502 });
  });
});

describe('getEnvironment (AM-16)', () => {
  const ENV_ID = '65a1b2c3d4e5f60718293a4b';
  const withRelease = { ...env, releaseService: 'releaseservice:3000' };

  test('reads the environment from releaseService with the caller token', async () => {
    const { calls, request } = fakeRequest(() => ({ status: 200, data: { data: { _id: ENV_ID, name: 'Staging', url: 'https://staging.example', projectId: 7 } } }));
    expect(await createClients({ request, env: withRelease }).getEnvironment(req, ENV_ID)).toEqual({ id: ENV_ID, name: 'Staging', url: 'https://staging.example' });
    expect(calls[0]).toMatchObject({
      method: 'get',
      url: `http://releaseservice:3000/api/v1/environments/${ENV_ID}`,
      headers: { Authorization: 'Bearer user-token', 'x-project-id': '7' }
    });
  });

  test('404 is null; an unreachable releaseService is 502', async () => {
    expect(await createClients({ request: async () => { throw httpError(404); }, env: withRelease }).getEnvironment(req, ENV_ID)).toBeNull();
    await expect(createClients({ request: async () => { throw httpError(500); }, env: withRelease }).getEnvironment(req, ENV_ID)).rejects.toMatchObject({ service: 'releaseService', status: 502 });
  });
});
