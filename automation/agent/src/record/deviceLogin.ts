// Signing the tester in for a recording: the OAuth device flow (RFC 8628) on
// Keycloak's public mern-app client, which has it enabled. The sign-in page
// opens in the recorder's own browser, so the tester signs in as themselves
// and every save is theirs (audited, checked by authorize('write')).

export interface TokenSource {
  token(): Promise<string>;
}

export function staticToken(token: string): TokenSource {
  return { token: async () => token };
}

type Post = (url: string, form: Record<string, string>) => Promise<{ status: number; data: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any

const REFRESH_MARGIN_MS = 30_000;

export async function deviceLogin(opts: {
  keycloakUrl: string;
  realm?: string;
  clientId?: string;
  post: Post;
  open: (url: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<TokenSource> {
  const realm = opts.realm ?? 'srckube';
  const clientId = opts.clientId ?? 'mern-app';
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const base = `${opts.keycloakUrl.replace(/\/+$/, '')}/realms/${realm}/protocol/openid-connect`;

  const device = await opts.post(`${base}/auth/device`, { client_id: clientId });
  if (device.status !== 200) throw new Error(`Keycloak would not start a sign-in (${device.status})`);
  await opts.open(device.data.verification_uri_complete ?? device.data.verification_uri);

  let interval = (device.data.interval ?? 5) * 1000;
  let granted: { access_token: string; refresh_token?: string; expires_in: number };
  for (;;) {
    await sleep(interval);
    const resp = await opts.post(`${base}/token`, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: device.data.device_code, client_id: clientId });
    if (resp.status === 200) {
      granted = resp.data;
      break;
    }
    const error = resp.data?.error;
    if (error === 'authorization_pending') continue;
    if (error === 'slow_down') {
      interval += 5000;
      continue;
    }
    if (error === 'expired_token') throw new Error('The sign-in code expired; run record again');
    if (error === 'access_denied') throw new Error('Sign-in was refused');
    throw new Error(`Sign-in failed: ${error ?? resp.status}`);
  }

  let access = granted.access_token;
  let refresh = granted.refresh_token;
  let expiresAt = now() + granted.expires_in * 1000;
  return {
    async token() {
      if (refresh && expiresAt - now() < REFRESH_MARGIN_MS) {
        const resp = await opts.post(`${base}/token`, { grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId });
        if (resp.status !== 200) throw new Error('Your sign-in has ended; run record again');
        access = resp.data.access_token;
        refresh = resp.data.refresh_token ?? refresh;
        expiresAt = now() + resp.data.expires_in * 1000;
      }
      return access;
    }
  };
}
