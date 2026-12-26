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
  <label for="remember">Remember me for</label> <select id="remember" name="remember"><option>1 day</option><option>30 days</option></select>
  <button type="submit">Sign in</button>
</form>`
  );
}

function homePage(email: string, delayMs: number, remember: string): string {
  // JSON.stringify plus < escaping keeps the email inert inside the script.
  const data = JSON.stringify(email).replace(/</g, '\\u003c');
  return page(
    'Home',
    `<main id="main"></main>
<p data-testid="remembered">Remembered for ${escapeHtml(remember)}</p>
<label for="q">Search</label> <input id="q" aria-label="Search">
<p data-testid="results"></p>
<script>
  document.getElementById('q').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') document.querySelector('[data-testid=results]').textContent = 'Results for ' + e.target.value;
  });
  setTimeout(function () {
    var banner = document.createElement('div');
    banner.setAttribute('data-testid', 'banner');
    banner.textContent = 'Welcome, ' + ${data};
    document.getElementById('main').appendChild(banner);
  }, ${delayMs});
</script>`
  );
}

// Awkward on purpose for the recorder: two buttons with the same name, a
// clickable <div> with no name at all, and a file input (not recorded yet).
function dupesPage(): string {
  return page(
    'Dupes',
    `<h1>Dupes</h1>
<button type="button" onclick="st('removed 1')">Remove</button>
<button type="button" onclick="st('removed 2')">Remove</button>
<div class="tile" onclick="st('div clicked')" style="width:40px;height:40px;background:#ccc"></div>
<input type="file" id="attachment" aria-label="Attachment">
<input type="date" aria-label="When">
<div contenteditable="true" aria-label="Notes" style="min-height:20px;border:1px solid #999"></div>
<p id="status"></p>
<script>function st(t) { document.getElementById('status').textContent = t; }</script>`
  );
}

// More awkward pages for the recorder's review fixes.
const extraPages: Record<string, () => string> = {
  // AD-06 / AD-07: a button enabled late, a spinner removed late, a link and a field with a value.
  '/depth': () => page('Depth', `<h1>Depth</h1>
<button type="button" id="go" disabled>Go</button>
<div id="spinner">Loading</div>
<a id="next" href="/dupes?from=depth" data-kind="nav">Next page</a>
<label for="qty">Quantity</label> <input id="qty" value="2">
<p data-testid="order">Order 4711</p>
<script>setTimeout(function () { document.getElementById('go').disabled = false; document.getElementById('spinner').remove(); }, 400);</script>`),
  // A show-password toggle turns the field into a text field mid-typing.
  '/pw': () => page('Pw', `<label for="pw">Password</label> <input id="pw" type="password">
<button type="button" id="show" onclick="var f=document.getElementById('pw'); f.type = f.type === 'password' ? 'text' : 'password'">Show</button>`),
  // A button in the main page and a field inside an iframe.
  '/frame': () => page('Frame', `<button type="button">Main button</button>
<iframe srcdoc="<label for='inner'>Inner</label> <input id='inner'>"></iframe>`),
  // An uppercase-styled submit button that navigates away.
  '/upper': () => page('Upper', `<form action="/dupes" method="get"><button style="text-transform:uppercase">Go on</button></form>`),
  // A link to another page whose element numbers restart.
  '/nav': () => page('Nav', `<a href="/dupes">Go to dupes</a>`)
};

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
          const remember = form.get('remember') === '30 days' ? '30 days' : '1 day';
          res.writeHead(303, {
            location: '/home',
            'set-cookie': [
              `user=${encodeURIComponent(opts.email)}; HttpOnly; Path=/; SameSite=Lax`,
              `remember=${encodeURIComponent(remember)}; HttpOnly; Path=/; SameSite=Lax`
            ]
          });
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
        return html(200, homePage(user, 50 + Math.floor(Math.random() * 351), cookie(req, 'remember') || '1 day'));
      }
      if (url.pathname === '/dupes' && req.method === 'GET') return html(200, dupesPage());
      if (url.pathname === '/csp' && req.method === 'GET') {
        return html(200, dupesPage(), { 'content-security-policy': "style-src 'self'; script-src 'self' 'unsafe-inline'; require-trusted-types-for 'script'" });
      }
      if (extraPages[url.pathname] && req.method === 'GET') return html(200, extraPages[url.pathname]());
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
