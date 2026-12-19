import { resolveValue, UnresolvedReferenceError, ResolutionContext } from '../src/resolve';

const ctx: ResolutionContext = {
  env: { baseUrl: 'https://shop.test' },
  data: { email: 'ann@example.com', 'user.name': 'Ann' },
  vars: { count: '3' },
  secrets: (name) => (name === 'shopPassword' ? 's3cret!' : undefined)
};

describe('resolveValue', () => {
  test('resolves each namespace', () => {
    expect(resolveValue('${env.baseUrl}', ctx)).toEqual({ value: 'https://shop.test', sensitive: false });
    expect(resolveValue('${data.email}', ctx)).toEqual({ value: 'ann@example.com', sensitive: false });
    expect(resolveValue('${vars.count}', ctx)).toEqual({ value: '3', sensitive: false });
    expect(resolveValue('${secret.shopPassword}', ctx)).toEqual({ value: 's3cret!', sensitive: true, secrets: ['s3cret!'] });
  });

  test('resolves references inside text', () => {
    expect(resolveValue('${env.baseUrl}/login?u=${data.user.name}', ctx).value).toBe('https://shop.test/login?u=Ann');
  });

  test('a value containing a secret is sensitive as a whole, and lists the raw secret', () => {
    expect(resolveValue('pw=${secret.shopPassword}', ctx)).toEqual({ value: 'pw=s3cret!', sensitive: true, secrets: ['s3cret!'] });
  });

  test('plain text passes through', () => {
    expect(resolveValue('Welcome', ctx)).toEqual({ value: 'Welcome', sensitive: false });
  });

  test('$${ is a literal ${', () => {
    expect(resolveValue('cost $${notARef}', ctx).value).toBe('cost ${notARef}');
  });

  test('an unknown name throws, naming the reference', () => {
    expect(() => resolveValue('${env.nope}', ctx)).toThrow(UnresolvedReferenceError);
    expect(() => resolveValue('${env.nope}', ctx)).toThrow('env.nope');
    expect(() => resolveValue('${secret.missing}', ctx)).toThrow('secret.missing');
  });
});
