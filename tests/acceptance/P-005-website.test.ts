// P-005 criteria 8 and 9: what the website reader refuses. Fake DNS and requests; nothing goes out.
import { describe, expect, test } from 'vitest';
import { WebsiteError } from '../../src/clients/website';
import { PUBLIC, TEXT, fakeWeb, html, pause, type Page } from './P-005-helpers';

const good: Page = { body: html(`<p>${TEXT}</p>`) };

/** The WebsiteError's code. Anything else fails the test. */
async function code(promise: Promise<unknown>) {
  const error = await promise.then(
    () => {
      throw new Error('expected a WebsiteError, but the page was read');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(WebsiteError);
  return (error as WebsiteError).code;
}

const BAD_V4 = [
  '127.0.0.1', '127.9.9.9', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
  '100.64.0.1', '100.127.255.254', '0.0.0.0', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255',
];
const BAD_V6 = ['::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:93.184.216.34'];

describe('criterion 8: refused with no connection', () => {
  test('criterion 8: an ordinary public page is read, over the address that was checked', async () => {
    const web = fakeWeb({ 'https://shop.test/': good }, { 'shop.test': [PUBLIC] });
    expect((await web.read('https://shop.test/')).text).toContain('sourdough');
    expect(web.requests).toEqual([{ url: 'https://shop.test/', address: PUBLIC }]);
  });

  test.each(['http://shop.test:80/', 'http://shop.test:443/', 'https://shop.test:443/', 'https://shop.test:80/'])(
    'criterion 8: ports 80 and 443 are allowed: %s',
    async (url) => {
      const web = fakeWeb({ [new URL(url).href]: good });
      expect((await web.read(url)).text).toContain('sourdough');
    },
  );

  test.each([
    'ftp://shop.test/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hello', 'gopher://shop.test/',
    'http://user@shop.test/', 'http://user:secret@shop.test/', 'http://:secret@shop.test/',
    'http://shop.test:8080/', 'https://shop.test:22/', 'http://shop.test:5432/', 'not a url', '',
  ])('criterion 8: the address %j is refused', async (url) => {
    const web = fakeWeb({ [URL.parse(url)?.href ?? url]: good });
    expect(await code(web.read(url))).toBe('unreachable');
    expect(web.requests).toEqual([]);
  });

  test.each([...BAD_V4, ...BAD_V6])('criterion 8: a name that resolves to %s is refused', async (address) => {
    const web = fakeWeb({ 'https://shop.test/': good }, { 'shop.test': [address] });
    expect(await code(web.read('https://shop.test/'))).toBe('unreachable');
    expect(web.requests).toEqual([]);
  });

  test.each([...BAD_V4.map((a) => `http://${a}/`), ...BAD_V6.map((a) => `http://[${a}]/`), 'http://2130706433/', 'http://0x7f.1/'])(
    'criterion 8: the literal address %s is refused',
    async (url) => {
      const web = fakeWeb({ [new URL(url).href]: good });
      expect(await code(web.read(url))).toBe('unreachable');
      expect(web.requests).toEqual([]);
    },
  );

  test('criterion 8: one non-public address among public ones refuses the host', async () => {
    const web = fakeWeb({ 'https://shop.test/': good }, { 'shop.test': [PUBLIC, '10.0.0.1'] });
    expect(await code(web.read('https://shop.test/'))).toBe('unreachable');
    expect(web.requests).toEqual([]);
  });

  test.each([301, 302, 303, 307, 308])('criterion 8: a %d redirect is followed when its target is allowed', async (status) => {
    const web = fakeWeb({ 'http://shop.test/': { status, headers: { location: '/home' } }, 'http://shop.test/home': good });
    expect((await web.read('http://shop.test/')).text).toContain('sourdough');
  });

  test.each([
    'http://127.0.0.1/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://inside.test/',
    'https://other.test:8443/', 'https://user:pw@other.test/', 'file:///etc/passwd',
  ])('criterion 8: a redirect to %s is refused like a first address', async (location) => {
    const web = fakeWeb(
      { 'https://shop.test/': { status: 302, headers: { location } }, [location]: good },
      { 'inside.test': ['192.168.0.10'] },
    );
    expect(await code(web.read('https://shop.test/'))).toBe('unreachable');
    expect(web.requests.map((r) => r.url)).toEqual(['https://shop.test/']);
  });
});

/** Redirects `hops` times, then answers with the page. */
const chain = (hops: number, delayMs = 0) =>
  Object.fromEntries([
    ...Array.from({ length: hops }, (_, i) => [`https://shop.test/${i}`, { status: 302, headers: { location: `/${i + 1}` }, delayMs }]),
    [`https://shop.test/${hops}`, { ...good, delayMs }],
  ]) as Record<string, Page>;

describe('criterion 9: limits', () => {
  test('criterion 9: 3 redirects are followed', async () => {
    expect((await fakeWeb(chain(3)).read('https://shop.test/0')).text).toContain('sourdough');
  });

  test('criterion 9: a fourth redirect fails', async () => {
    const web = fakeWeb(chain(4));
    expect(await code(web.read('https://shop.test/0'))).toBe('unreachable');
    expect(web.requests).toHaveLength(4);
  });

  test('criterion 9: a server that does not answer fails after 10 seconds', async () => {
    const began = Date.now();
    expect(await code(fakeWeb({ 'https://shop.test/': { ...good, delayMs: 60_000 } }).read('https://shop.test/'))).toBe('unreachable');
    expect(Date.now() - began).toBeGreaterThan(8_000);
    expect(Date.now() - began).toBeLessThan(13_000);
  }, 30_000);

  test('criterion 9: the 10 seconds cover all redirects together', async () => {
    const began = Date.now();
    expect(await code(fakeWeb(chain(3, 4_000)).read('https://shop.test/0'))).toBe('unreachable');
    expect(Date.now() - began).toBeLessThan(13_000);
  }, 30_000);

  test('criterion 9: a body that stalls halfway fails after 10 seconds', async () => {
    const stop = new AbortController();
    async function* body() {
      yield Buffer.from(html(`<p>${TEXT}</p>`));
      await pause(60_000, stop.signal);
    }
    const began = Date.now();
    await code(fakeWeb({ 'https://shop.test/': { body: body() } }).read('https://shop.test/'));
    expect(Date.now() - began).toBeLessThan(13_000);
    stop.abort();
  }, 30_000);

  test('criterion 9: a page just under 2 MB is read', async () => {
    const web = fakeWeb({ 'https://shop.test/': { body: html(`<p>${TEXT}</p><!--${'x'.repeat(1_900_000)}-->`) } });
    expect((await web.read('https://shop.test/')).text).toContain('sourdough');
  });

  test('criterion 9: a page over 2 MB fails, without reading it all', async () => {
    let sent = 0;
    async function* body() {
      yield Buffer.from(html(`<p>${TEXT}</p>`));
      while (sent < 50_000_000) {
        sent += 100_000;
        yield Buffer.alloc(100_000, 'x');
      }
    }
    await code(fakeWeb({ 'https://shop.test/': { body: body() } }).read('https://shop.test/'));
    expect(sent).toBeLessThan(5_000_000);
  });

  test.each([201, 204, 206, 400, 403, 404, 500, 503])('criterion 9: status %d fails', async (status) => {
    await code(fakeWeb({ 'https://shop.test/': { ...good, status } }).read('https://shop.test/'));
  });

  test.each(['application/json', 'text/plain', 'application/pdf', 'image/png', ''])('criterion 9: type %j fails', async (type) => {
    await code(fakeWeb({ 'https://shop.test/': { ...good, headers: { 'content-type': type } } }).read('https://shop.test/'));
  });

  test('criterion 9: compressed content is refused, so the size limit holds', async () => {
    await code(fakeWeb({ 'https://shop.test/': { ...good, headers: { 'content-encoding': 'gzip' } } }).read('https://shop.test/'));
  });

  test.each([
    ['nothing', ''],
    ['under 200 characters', html(`<p>${'a'.repeat(150)}</p>`)],
    ['only script, style and comments', html(`<script>${TEXT}</script><style>${TEXT}</style><!-- ${TEXT} --><p>Hello</p>`)],
    ['mostly spacing', html(`<p>a${' '.repeat(1000)}b</p>${'<div></div>'.repeat(300)}`)],
  ])('criterion 9: a page with %s has no readable text', async (_name, body) => {
    expect(await code(fakeWeb({ 'https://shop.test/': { body } }).read('https://shop.test/'))).toBe('empty');
  });

  test('criterion 9: a name that does not resolve is unreachable', async () => {
    expect(await code(fakeWeb({}).read('https://nowhere.invalid/'))).toBe('unreachable');
  });
});
