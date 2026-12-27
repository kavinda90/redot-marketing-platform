// Reads the text of a client's home page. The address is client data, so only public web servers are contacted.
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const MAX_BYTES = 2 * 1024 * 1024;
const MIN_TEXT = 200;
const MAX_TEXT_CHARS = 30_000;
const MAX_TEXT_BYTES = 50_000;

export class WebsiteError extends Error {
  constructor(readonly code: 'unreachable' | 'empty') {
    super(`The website is ${code}`);
    this.name = 'WebsiteError';
  }
}

interface Address {
  address: string;
  family: number;
}
interface Deps {
  lookup(hostname: string): Promise<Address[]>;
  request(
    url: URL,
    address: Address,
    signal: AbortSignal,
  ): Promise<{ status: number; headers: IncomingHttpHeaders; body: AsyncIterable<Uint8Array> }>;
}

const blocked4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) {
  blocked4.addSubnet(net, bits, 'ipv4');
}
// For IPv6 only global unicast is allowed, which leaves out loopback, private, mapped and translated addresses.
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
// Inside it: protocol assignments (with Teredo), documentation, and 6to4, which can carry a private IPv4 address.
const blocked6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  blocked6.addSubnet(net, bits, 'ipv6');
}

function isPublic(address: string) {
  const family = isIP(address);
  if (family === 4) return !blocked4.check(address, 'ipv4');
  return family === 6 && global6.check(address, 'ipv6') && !blocked6.check(address, 'ipv6');
}

const network: Deps = {
  lookup: (hostname) => lookup(hostname, { all: true }),
  request: (url, address, signal) =>
    new Promise((resolve, reject) => {
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const req = send(url, {
        agent: false,
        signal,
        headers: { accept: 'text/html', 'accept-encoding': 'identity', 'user-agent': 'RedotIntake/1.0' },
        // The address that was checked. A second DNS lookup could answer differently.
        lookup: (_hostname, options, done) =>
          options.all ? done(null, [address]) : done(null, address.address, address.family),
      });
      req.on('error', reject);
      req.on('response', (res) => {
        res.on('error', () => {});
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res });
      });
      req.end();
    }),
};

async function fetchPage(start: string, deps: Deps, signal: AbortSignal) {
  let url = new URL(start);
  for (let redirects = 0; ; redirects += 1) {
    const allowed = ['http:', 'https:'].includes(url.protocol) && ['', '80', '443'].includes(url.port);
    if (!allowed || url.username || url.password) throw new WebsiteError('unreachable');
    const addresses = await deps.lookup(url.hostname.replace(/^\[|\]$/g, ''));
    if (!addresses.length || !addresses.every((a) => isPublic(a.address))) throw new WebsiteError('unreachable');
    signal.throwIfAborted();
    const { status, headers, body } = await deps.request(url, addresses[0]!, signal);

    if ([301, 302, 303, 307, 308].includes(status) && headers.location) {
      if (redirects === MAX_REDIRECTS) throw new WebsiteError('unreachable');
      url = new URL(headers.location, url);
      continue;
    }
    if (status !== 200) throw new WebsiteError('unreachable');
    // Compressed content could unpack to far more than the size limit.
    if ((headers['content-encoding'] ?? 'identity') !== 'identity') throw new WebsiteError('unreachable');
    const type = headers['content-type'] ?? '';
    if (!/^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(type)) throw new WebsiteError('empty');

    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body) {
      signal.throwIfAborted();
      size += chunk.length;
      if (size > MAX_BYTES) throw new WebsiteError('unreachable');
      chunks.push(chunk);
    }
    return { bytes: Buffer.concat(chunks), charset: /charset="?([\w.:-]+)/i.exec(type)?.[1] };
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', commat: '@', period: '.', shy: '' };

// Tags that a browser shows with no space around them, and custom elements. Every other tag separates words.
const INLINE =
  /^<\/?(?:a|abbr|acronym|b|bdi|bdo|big|cite|code|data|del|dfn|em|font|i|ins|kbd|mark|nobr|q|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var|wbr|[a-z][\w.]*-[\w.-]*)(?![\w-])/i;

// Every pattern here is linear: a page is outside text, and backtracking over 2 MB would stall the worker.
function visibleText(html: string) {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)(?![\w-])[\s\S]*?(?:<\/\1(?![\w-])[^<>]*>|$)/gi, (hidden) =>
      hidden.startsWith('<!') ? '' : ' ',
    )
    .replace(/<[a-z!/?][^<>]*>/gi, (tag) => (INLINE.test(tag) ? '' : ' '))
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? entity;
      const code = Number(name[1]?.toLowerCase() === 'x' ? `0${name.slice(1)}` : name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    // Also characters that are not seen but would split a word: soft hyphen, zero-width space and joiner.
    .replace(/[\0\p{Surrogate}\u00ad\u200b\u2060\ufeff]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// The lookbehind makes a match start only at the beginning of a run, which keeps this linear.
// Letters include their combining marks (\p{M}) and joiners, as many scripts and decomposed accents need them.
const EMAIL =
  /(?<![\p{L}\p{M}\p{N}\p{Join_C}._%+'-])[\p{L}\p{M}\p{N}\p{Join_C}._%+'-]+@(?:[\p{L}\p{M}\p{N}\p{Join_C}-]+\.)+\p{L}[\p{L}\p{M}\p{Join_C}]+/gu;

export const hideEmails = (text: string) => text.replace(EMAIL, '[email]');

/** Cuts between characters, at whichever limit comes first. */
function cut(text: string) {
  let chars = 0;
  let bytes = 0;
  for (const letter of text) {
    bytes += Buffer.byteLength(letter);
    if (chars + letter.length > MAX_TEXT_CHARS || bytes > MAX_TEXT_BYTES) break;
    chars += letter.length;
  }
  return text.slice(0, chars);
}

function decode(bytes: Buffer, charset = 'utf-8') {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** The text of the page at this address, with email addresses hidden. Throws WebsiteError. */
export async function readWebsite(url: string, deps: Deps = network): Promise<{ text: string }> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  // One limit for everything, also for a server or lookup that ignores the signal.
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new WebsiteError('unreachable')), TIMEOUT_MS);
  });
  let page;
  try {
    page = await Promise.race([fetchPage(url, deps, controller.signal), limit]);
  } catch (error) {
    throw error instanceof WebsiteError ? error : new WebsiteError('unreachable');
  } finally {
    clearTimeout(timer);
    // Closes any connection still open.
    controller.abort();
  }
  const text = visibleText(decode(page.bytes, page.charset));
  if (text.length < MIN_TEXT) throw new WebsiteError('empty');
  return { text: cut(hideEmails(text)) };
}
