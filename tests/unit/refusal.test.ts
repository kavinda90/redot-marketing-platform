import { expect, test } from 'vitest';
import { refusal } from '../../src/app/refusal';

// Callers pass fixed text, so only this reaches the escaping.
test('refusal escapes the message, the address and the words of the link', async () => {
  const html = await refusal(403, `<b>&'"`, { href: '/a"><script>', label: '<img>' }).text();
  expect(html).toContain('<p>&lt;b&gt;&amp;&#39;&quot;</p>');
  expect(html).toContain('<a href="/a&quot;&gt;&lt;script&gt;">&lt;img&gt;</a>');
});
