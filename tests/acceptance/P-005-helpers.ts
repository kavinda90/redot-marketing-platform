// Shared by the P-005 tests: fake DNS and a fake web server for readWebsite.
//
// The spec says `deps` replaces DNS lookup and the request but gives no shape. These tests fix it:
//   lookup(hostname) => Promise<{ address: string; family: 4 | 6 }[]>
//   request(url: URL, address: { address, family }, signal: AbortSignal)
//     => Promise<{ status: number; headers: Record<string, string> (lower-case names); body: AsyncIterable<Uint8Array> }>
// `address` is the one that passed the check, so that the name is not looked up a second time.
import { isIP } from 'node:net';
import { readWebsite } from '../../src/clients/website';

export const PUBLIC = '93.184.216.34';

export interface Address {
  address: string;
  family: 4 | 6;
}

export interface Page {
  status?: number;
  headers?: Record<string, string>;
  body?: string | AsyncIterable<Uint8Array>;
  /** Waits this long before answering, unless aborted. */
  delayMs?: number;
}

export const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    });
  });

async function* once(text: string) {
  yield Buffer.from(text);
}

/** `dns` maps a host name to its addresses; `pages` maps a full URL to the answer. */
export function fakeWeb(pages: Record<string, Page>, dns: Record<string, string[]> = {}) {
  const requests: { url: string; address: string }[] = [];
  const deps = {
    async lookup(hostname: string): Promise<Address[]> {
      const host = hostname.replace(/^\[|\]$/g, '');
      const found = isIP(host) ? [host] : (dns[host] ?? (host.endsWith('.test') ? [PUBLIC] : undefined));
      if (!found) throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
      return found.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
    },
    async request(url: URL, address: Address, signal: AbortSignal) {
      requests.push({ url: url.href, address: address.address });
      const page = pages[url.href];
      if (!page) throw new Error('ECONNREFUSED');
      if (page.delayMs) await pause(page.delayMs, signal);
      const body = page.body ?? '';
      return {
        status: page.status ?? 200,
        headers: { 'content-type': 'text/html; charset=utf-8', ...page.headers },
        body: typeof body === 'string' ? once(body) : body,
      };
    },
  };
  return { deps, requests, read: (url: string) => readWebsite(url, deps as never) };
}

export const WORDS = 'We bake sourdough bread for families in Vancouver and Burnaby. ';
/** Comfortably over the 200 characters a page needs. */
export const TEXT = WORDS.repeat(6).trim();
export const html = (body: string) => `<!doctype html><html><head><title>Bakery</title></head><body>${body}</body></html>`;
