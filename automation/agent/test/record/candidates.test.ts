import { candidates } from '../../src/record/candidates';
import { ElementDescription } from '../../src/record/types';

const d = (over: Partial<ElementDescription>): ElementDescription => ({ tag: 'button', cssPath: 'form > button', xpath: '/html/body/form/button', ...over });

describe('candidates (OR-02 order)', () => {
  test('a named button with a stable id: role, css id, xpath', () => {
    expect(candidates(d({ role: 'button', name: 'Sign in', id: 'submit' }))).toEqual([
      { strategy: 'role', value: 'button', name: 'Sign in' },
      { strategy: 'css', value: '#submit' },
      { strategy: 'xpath', value: '/html/body/form/button' }
    ]);
  });

  test('testId comes before label', () => {
    const list = candidates(d({ tag: 'input', role: 'textbox', name: 'Email', label: 'Email', testId: 'email', cssPath: 'form > input' }));
    expect(list.map((l) => l.strategy)).toEqual(['role', 'testId', 'label', 'css', 'xpath']);
    expect(list[1]).toEqual({ strategy: 'testId', value: 'email' });
    expect(list[2]).toEqual({ strategy: 'label', value: 'Email' });
  });

  test('short static text gets a text locator; long text does not; inputs never do', () => {
    expect(candidates(d({ tag: 'span', text: 'Welcome back' })).map((l) => l.strategy)).toEqual(['text', 'css', 'xpath']);
    expect(candidates(d({ tag: 'span', text: 'x'.repeat(50) })).map((l) => l.strategy)).toEqual(['css', 'xpath']);
    expect(candidates(d({ tag: 'input', text: 'abc' })).map((l) => l.strategy)).toEqual(['css', 'xpath']);
  });

  test.each(['a8f3c9e1b2', '12345', 'ember123', ':r1:'])('a generated id (%s) is not used; the css path is', (id) => {
    expect(candidates(d({ id }))).toContainEqual({ strategy: 'css', value: 'form > button' });
    expect(candidates(d({ id }))).not.toContainEqual({ strategy: 'css', value: `#${id}` });
  });

  test('xpath is always last and role needs a name', () => {
    const list = candidates(d({ role: 'button' }));
    expect(list[list.length - 1].strategy).toBe('xpath');
    expect(list.some((l) => l.strategy === 'role')).toBe(false);
  });
});
