import { pageName, baseName, NameBook, camel } from '../../src/record/naming';
import { ElementDescription } from '../../src/record/types';

const d = (over: Partial<ElementDescription>): ElementDescription => ({ tag: 'button', cssPath: 'button', xpath: '/html/body/button', ...over });

describe('naming', () => {
  test.each([
    ['https://a.test/account/settings?x=1', 'Settings'],
    ['https://a.test/', 'Home'],
    ['https://a.test', 'Home'],
    ['https://a.test/orders/123', 'Orders'],
    ['https://a.test/sign-in', 'SignIn'],
    ['https://a.test/a8f3c9e1b2c4d5e6', 'Home']
  ])('pageName(%s) = %s', (url, page) => {
    expect(pageName(url)).toBe(page);
  });

  test('baseName prefers the accessible name, then label, testId, placeholder, tag', () => {
    expect(baseName(d({ name: 'Sign in' }))).toBe('SignIn');
    expect(baseName(d({ tag: 'input', label: 'E-mail address' }))).toBe('EMailAddress');
    expect(baseName(d({ tag: 'div', testId: 'save-btn' }))).toBe('SaveBtn');
    expect(baseName(d({ tag: 'input', placeholder: 'Your city' }))).toBe('YourCity');
    expect(baseName(d({ tag: 'div' }))).toBe('Div');
    expect(baseName(d({ name: '1 click buy' }))).toBe('Button1ClickBuy');
    expect(baseName(d({ name: '★★★' }))).toBe('Button');
  });

  test('a long accessible name is cut to five words', () => {
    expect(baseName(d({ name: 'Add the selected items to my shopping basket now' }))).toBe('AddTheSelectedItemsTo');
  });

  test('NameBook hands out free names', () => {
    const book = new NameBook(['Login.Email']);
    expect(book.claim('Login', 'Email')).toBe('Login.Email2');
    expect(book.claim('Login', 'Email')).toBe('Login.Email3');
    expect(book.claim('Login', 'Password')).toBe('Login.Password');
  });

  test('camel', () => {
    expect(camel('Login.Password')).toBe('loginPassword');
    expect(camel('Home.SearchBox2')).toBe('homeSearchBox2');
  });
});
