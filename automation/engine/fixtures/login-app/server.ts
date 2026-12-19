// A small login application for the adapter tests and the 20-run spike.
//
// It is deliberately a little awkward, the way real applications are: the
// welcome banner renders 50–400 ms AFTER the page loads, from client-side
// script, so a replay passes only if the engine waits for the element instead
// of racing the page. Credentials are checked on the server; a wrong password
// returns the login form with an error, not the home page.

import http from 'http';
import { AddressInfo } from 'net';

export interface LoginApp {
  url: string;
  close(): Promise<void>;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
}

function loginPage(error?: string): string {
  return page(
    'Sign in',
    `<h1>Sign in</h1>
${error ? `<p role="alert">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/login">
  <label for="email">Email</label> <input id="email" name="email" type="email" autocomplete="off">
  <label for="password">Password</label> <input id="password" name="password" type="password">
  <button type="submit">Sign in</button>
</form>`
  );
}

function homePage(email: string, delayMs: number): string {
  // JSON.stringify plus < escaping keeps the email inert inside the script.
  const data = JSON.stringify(email).replace(/</g, '\\u003c');
  return page(
    'Home',
    `<main id="main"></main>
<script>
  setTimeout(function () {
    var banner = document.createElement('div');
    banner.setAttribute('data-testid', 'banner');
    banner.textContent = 'Welcome, ' + ${data};
    document.getElementById('main').appendChild(banner);
  }, ${delayMs});
</script>`
  );
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 10_000) req.destroy();
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function cookie(req: http.IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

export function startLoginApp(opts: { email: string; password: string }): Promise<LoginApp> {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const html = (status: number, body: string, headers: http.OutgoingHttpHeaders = {}) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers });
      res.end(body);
    };
    try {
      if (url.pathname === '/login' && req.method === 'GET') return html(200, loginPage());
      if (url.pathname === '/login' && req.method === 'POST') {
        const form = new URLSearchParams(await readBody(req));
        if (form.get('email') === opts.email && form.get('password') === opts.password) {
          res.writeHead(303, { location: '/home', 'set-cookie': `user=${encodeURIComponent(opts.email)}; HttpOnly; Path=/; SameSite=Lax` });
          return res.end();
        }
        return html(200, loginPage('Wrong email or password'));
      }
      if (url.pathname === '/home' && req.method === 'GET') {
        const user = cookie(req, 'user');
        if (user !== opts.email) {
          res.writeHead(303, { location: '/login' });
          return res.end();
        }
        return html(200, homePage(user, 50 + Math.floor(Math.random() * 351)));
      }
      return html(404, page('Not found', '<h1>Not found</h1>'));
    } catch {
      return html(500, page('Error', '<h1>Error</h1>'));
    }
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done()))
      });
    });
  });
}
