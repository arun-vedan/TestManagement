const { specRequirements } = require('../../lib/specRequirements');
const { loginSpec } = require('../../testHelpers/fixtures');

test('finds keywords, elements and every referenced env, data and secret name', () => {
  const r = specRequirements(loginSpec());
  expect(r.keywords).toEqual(['open', 'fill', 'fill', 'click', 'expect']);
  expect([...r.elements]).toEqual(['Login.Email', 'Login.Password', 'Login.SignIn', 'Home.Banner']);
  expect([...r.env]).toEqual(['baseUrl']);
  expect([...r.data]).toEqual(['email']);
  expect([...r.secrets]).toEqual(['loginPassword']);
});

test('finds references in expect contains, and ignores $${ literals', () => {
  const r = specRequirements({
    steps: [{ expect: { element: 'A.B', contains: 'Hi ${data.name} $${env.notARef}' } }]
  });
  expect([...r.data]).toEqual(['name']);
  expect([...r.env]).toEqual([]);
});
