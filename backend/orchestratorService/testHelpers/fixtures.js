// The Phase 0 login test, as a user would queue it.
const loginSpec = () => ({
  spec: 'srckube/v1',
  testCase: 'TC-1',
  application: 'login-fixture',
  steps: [
    { open: { url: '${env.baseUrl}/login' } },
    { fill: { element: 'Login.Email', value: '${data.email}' } },
    { fill: { element: 'Login.Password', value: '${secret.loginPassword}' } },
    { click: { element: 'Login.SignIn' } },
    { expect: { element: 'Home.Banner', contains: 'Welcome' } }
  ]
});

// Lists, not maps: names such as Login.Email contain dots, and the standard
// security stack (express-mongo-sanitize) deletes every dotted key in a body.
const loginElements = () => [
  { name: 'Login.Email', locators: [{ strategy: 'label', value: 'Email' }] },
  { name: 'Login.Password', locators: [{ strategy: 'label', value: 'Password' }] },
  { name: 'Login.SignIn', locators: [{ strategy: 'role', value: 'button', name: 'Sign in' }] },
  { name: 'Home.Banner', locators: [{ strategy: 'testId', value: 'banner' }] }
];

const loginJob = () => ({
  spec: loginSpec(),
  elements: loginElements(),
  env: [{ name: 'baseUrl', value: 'http://localhost:4100' }],
  data: [{ name: 'email', value: 'ann@example.com' }]
});

// What the agent receives on claim: maps, keyed by name.
const loginClaim = () => ({
  elements: Object.fromEntries(loginElements().map((e) => [e.name, e.locators])),
  env: { baseUrl: 'http://localhost:4100' },
  data: { email: 'ann@example.com' }
});

module.exports = { loginSpec, loginElements, loginJob, loginClaim };
