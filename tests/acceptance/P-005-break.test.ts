// P-005 criterion 10: an address a visitor reads on the page must not reach the model, however the HTML spells it.
import { describe, expect, test } from 'vitest';
import { TEXT, fakeWeb, html } from './P-005-helpers';

const read = async (body: string) =>
  (await fakeWeb({ 'https://shop.test/': { body: html(`<p>${body}</p><p>${TEXT}</p>`) } }).read('https://shop.test/')).text;

describe('criterion 10: email addresses become [email]', () => {
  test.each([
    ['comments between the parts, as React server rendering writes them', 'zed<!-- -->@<!-- -->acme.test'],
    ['an inline tag around the name', '<span>zed</span>@acme.test'],
    ['an inline tag around the @', 'zed<span>@</span>acme.test'],
    ['the @ written as &commat;', 'zed&commat;acme.test'],
    ['an accent stored as a separate character', 'zede\u0301@acme.test'],
  ])('criterion 10: %s', async (_name, markup) => {
    const text = await read(markup);
    expect(text).toContain('[email]');
    expect(text).not.toContain('acme.test');
  });
});
