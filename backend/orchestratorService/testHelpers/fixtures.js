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

const loginElements = () => ({
  'Login.Email': [{ strategy: 'label', value: 'Email' }],
  'Login.Password': [{ strategy: 'label', value: 'Password' }],
  'Login.SignIn': [{ strategy: 'role', value: 'button', name: 'Sign in' }],
  'Home.Banner': [{ strategy: 'testId', value: 'banner' }]
});

const loginJob = () => ({
  spec: loginSpec(),
  elements: loginElements(),
  env: { baseUrl: 'http://localhost:4100' },
  data: { email: 'ann@example.com' }
});

module.exports = { loginSpec, loginElements, loginJob };
