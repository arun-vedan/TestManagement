import { deviceLogin, staticToken } from '../../src/record/deviceLogin';

type Reply = { status: number; data: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const KC = 'https://auth.test';
const DEVICE = `${KC}/realms/srckube/protocol/openid-connect/auth/device`;
const TOKEN = `${KC}/realms/srckube/protocol/openid-connect/token`;

function fake(tokenReplies: Reply[]) {
  const posts: [string, Record<string, string>][] = [];
  const opened: string[] = [];
  const waits: number[] = [];
  let clock = 0;
  return {
    posts,
    opened,
    waits,
    advance: (ms: number) => (clock += ms),
    opts: {
      keycloakUrl: KC,
      post: async (url: string, form: Record<string, string>): Promise<Reply> => {
        posts.push([url, form]);
        if (url === DEVICE) return { status: 200, data: { device_code: 'dc', user_code: 'ABCD-EFGH', verification_uri_complete: `${KC}/device?user_code=ABCD-EFGH`, interval: 5, expires_in: 600 } };
        return tokenReplies.shift() ?? { status: 500, data: {} };
      },
      open: async (url: string) => void opened.push(url),
      sleep: async (ms: number) => {
        waits.push(ms);
        clock += ms;
      },
      now: () => clock
    }
  };
}

const pending = { status: 400, data: { error: 'authorization_pending' } };
const granted = (access: string, expires = 300) => ({ status: 200, data: { access_token: access, refresh_token: `r-${access}`, expires_in: expires } });

describe('deviceLogin (Keycloak device flow, mern-app)', () => {
  test('opens the sign-in page, polls until granted, and returns the token', async () => {
    const f = fake([pending, pending, granted('a1')]);
    const tokens = await deviceLogin(f.opts);
    expect(f.opened).toEqual([`${KC}/device?user_code=ABCD-EFGH`]);
    expect(f.posts[0]).toEqual([DEVICE, { client_id: 'mern-app' }]);
    expect(f.posts[1]).toEqual([TOKEN, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: 'dc', client_id: 'mern-app' }]);
    expect(f.waits).toEqual([5000, 5000, 5000]);
    expect(await tokens.token()).toBe('a1');
  });

  test('slow_down waits 5 s longer each time', async () => {
    const f = fake([{ status: 400, data: { error: 'slow_down' } }, granted('a1')]);
    await deviceLogin(f.opts);
    expect(f.waits).toEqual([5000, 10000]);
  });

  test('an expired code says to start again', async () => {
    const f = fake([{ status: 400, data: { error: 'expired_token' } }]);
    await expect(deviceLogin(f.opts)).rejects.toThrow('The sign-in code expired; run record again');
  });

  test('a refused sign-in says so', async () => {
    const f = fake([{ status: 400, data: { error: 'access_denied' } }]);
    await expect(deviceLogin(f.opts)).rejects.toThrow('Sign-in was refused');
  });

  test('a token about to expire is refreshed', async () => {
    const f = fake([granted('a1', 60), granted('a2', 300)]);
    const tokens = await deviceLogin(f.opts);
    f.advance(40_000);
    expect(await tokens.token()).toBe('a2');
    expect(f.posts[2]).toEqual([TOKEN, { grant_type: 'refresh_token', refresh_token: 'r-a1', client_id: 'mern-app' }]);
    expect(await tokens.token()).toBe('a2');
    expect(f.posts).toHaveLength(3);
  });

  test('staticToken just returns it', async () => {
    expect(await staticToken('t').token()).toBe('t');
  });
});
