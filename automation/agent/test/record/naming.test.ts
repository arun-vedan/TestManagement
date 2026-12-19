import { pageName, baseName, NameBook, camel } from '../../src/record/naming';
import { ElementDescription } from '../../src/record/types';

const d = (over: Partial<ElementDescription>): ElementDescription => ({ tag: 'button', role: 'button', cssPath: 'button', xpath: '/html/body/button', ...over });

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
    expect(baseName(d({ tag: 'input', role: 'textbox', label: 'E-mail address' }))).toBe('EMailAddress');
    expect(baseName(d({ tag: 'div', role: undefined, testId: 'save-btn' }))).toBe('SaveBtn');
    expect(baseName(d({ tag: 'input', role: undefined, placeholder: 'Your city' }))).toBe('YourCity');
    expect(baseName(d({ tag: 'div', role: undefined }))).toBe('Div');
    expect(baseName(d({ name: '1 click buy' }))).toBe('Button1ClickBuy');
    expect(baseName(d({ name: '★★★' }))).toBe('Button');
  });

  test('an element with no role is named by its test id or label before its text', () => {
    expect(baseName(d({ tag: 'div', role: undefined, name: 'Welcome, ann@example.com', testId: 'banner' }))).toBe('Banner');
    expect(baseName(d({ tag: 'p', role: undefined, name: 'Total 42', text: 'Total 42' }))).toBe('Total42');
    expect(baseName(d({ tag: 'button', role: 'button', name: 'Save', testId: 'save-btn' }))).toBe('Save');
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
