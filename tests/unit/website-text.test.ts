import { describe, expect, test } from 'vitest';
import { hideEmails, readWebsite } from '../../src/clients/website';

const read = (body: string, address = '93.184.216.34') =>
  readWebsite('https://shop.test/', {
    lookup: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
    request: async () => ({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: (async function* () {
        yield Buffer.from(body);
      })(),
    }),
  });

const filler = 'bread '.repeat(50);

describe('website text', () => {
  test('entities are decoded before email addresses are hidden', async () => {
    const { text } = await read(`<p>${filler} Fish &amp; chips &#x41;&#66; &#99999999; jane&#64;shop.test</p>`);
    expect(text).toContain('Fish & chips AB &#99999999; [email]');
  });

  test('comments and inline tags do not split words, other tags do', async () => {
    const { text } = await read(`<p>${filler}</p><p>Sour<!-- -->dough <b>ry</b>e<br>oat</p><div>spelt</div>rice`);
    expect(text).toContain('Sourdough rye oat spelt rice');
  });

  test.each([
    'अनिल@acme.test',
    'anil@उदाहरण.भारत',
    'ze&shy;d&#x200B;@acme&period;test',
    '<my-name>zed</my-name>@acme.test',
  ])('no part of %s is left', async (address) => {
    expect((await read(`<p>${filler}</p><p>Mail ${address} today</p>`)).text).toContain('Mail [email] today');
  });

  test('an unclosed script or comment hides the rest of the page', async () => {
    expect((await read(`<p>${filler}</p><script>hidden`)).text).not.toContain('hidden');
    expect((await read(`<p>${filler}</p><!-- hidden`)).text).not.toContain('hidden');
  });

  test('a long run without an address is handled quickly', () => {
    const began = Date.now();
    hideEmails('a'.repeat(1_000_000));
    hideEmails('e\u0301'.repeat(500_000));
    hideEmails(`a@${'a.'.repeat(500_000)}`);
    expect(Date.now() - began).toBeLessThan(1_000);
  });

  test.each(['2002:7f00:1::', '64:ff9b::7f00:1', '2001:db8::1', '2001::1', '192.0.2.1', '198.18.0.1'])(
    'the special address %s is refused',
    async (address) => {
      await expect(read(filler, address)).rejects.toMatchObject({ code: 'unreachable' });
    },
  );

  test('a public IPv6 address is allowed', async () => {
    expect((await read(filler, '2606:4700::1111')).text).toContain('bread');
  });
});
