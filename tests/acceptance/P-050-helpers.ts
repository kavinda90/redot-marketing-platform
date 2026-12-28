// Shared by the P-050 tests: filling in a form in the P-049 browser, standing in for the API's reply, and Tab.
import type { Browser } from './P-049-helpers';
import type { World } from './P-003-helpers';

export type Role = 'owner' | 'approver' | 'viewer';

export async function visit(b: Browser, path: string, role: Role | null = 'approver', width = 1360) {
  await b.as(role);
  await b.width(width);
  await b.goto(path);
}

/** Runs in the page: whether an element is drawn. */
export const SHOWN = `((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden')`;

/** Sets the control with this name, as typing would. */
export const fill = (b: Browser, name: string, value: string) =>
  b.evaluate(`(() => {
    const c = document.querySelector('main form [name=' + JSON.stringify(${JSON.stringify(name)}) + ']');
    if (!c) throw new Error('no control named ' + ${JSON.stringify(name)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(c), 'value').set.call(c, ${JSON.stringify(value)});
    c.dispatchEvent(new Event('input', { bubbles: true }));
    c.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);

export const valueOf = (b: Browser, name: string) =>
  b.evaluate<string>(`document.querySelector('main form [name=' + JSON.stringify(${JSON.stringify(name)}) + ']').value`);

/** Fills in what a new client needs before it can be saved. */
export async function required(b: Browser, name = 'P050 client') {
  await fill(b, 'name', name);
  await fill(b, 'website', 'https://p050.example');
  await fill(b, 'timezone', 'America/Vancouver');
  await fill(b, 'currency', 'CAD');
}

/**
 * Replaces the page's calls to /api/. Each call takes the next reply: a status and body, 'lost' (no reply comes)
 * or 'hang' (nothing happens until `release`). With nothing queued the call goes to the app.
 */
export type Reply = 'lost' | 'hang' | { status: number; body: unknown };
export async function replies(b: Browser, ...queued: Reply[]) {
  await b.evaluate(`(() => {
    if (!window.p050) {
      window.p050 = { queue: [], sent: 0, done: 0 };
      const real = window.fetch;
      window.fetch = async (url, options) => {
        if (!String(url).includes('/api/')) return real(url, options);
        window.p050.sent += 1;
        const next = window.p050.queue.shift();
        try {
          if (next === undefined) return await real(url, options);
          if (next === 'lost') throw new TypeError('Failed to fetch');
          if (next === 'hang') await new Promise((resolve) => { window.p050.release = resolve; });
          if (next === 'hang') throw new TypeError('Failed to fetch');
          return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'content-type': 'application/json' } });
        } finally {
          window.p050.done += 1;
        }
      };
    }
    window.p050.queue.push(...${JSON.stringify(queued)});
  })()`);
}

export const sent = (b: Browser) => b.evaluate<number>('window.p050 ? window.p050.sent : 0');

/** The save button of the client forms. */
export const SAVE = `[...document.querySelectorAll('main form button')].find((x) => x.type === 'submit')`;

/** Presses the save button, without the browser's own checks, so that the server's messages can be seen. */
export const press = (b: Browser) =>
  b.evaluate(`(() => { const button = ${SAVE}; button.form.noValidate = true; button.click(); })()`);

/** Presses save and waits for the reply to be on the page. */
export async function save(b: Browser) {
  await replies(b);
  const before = await b.evaluate<number>('window.p050.done');
  await press(b);
  await b.waitFor('the reply', () => b.evaluate<boolean>(`window.p050.done > ${before}`));
  await b.waitFor('the summary', () =>
    b.evaluate<boolean>(`Boolean(document.querySelector('main form [role=alert]')) && !(${SAVE}).disabled`),
  );
}

export const summary = async (b: Browser) =>
  (await b.evaluate<string>(`document.querySelector('main form [role=alert]').innerText`)).split('\n').map((line) => line.trim());

export interface FieldState {
  invalid: string | null;
  /** The texts of the elements aria-describedby names. */
  described: string[];
  /** For each message: that it comes after the input, and the text drawn between the two. Null when not described. */
  messages: ({ after: boolean; between: string } | null)[];
}

/** What the input with this name says about itself. */
export const field = (b: Browser, name: string, ...messages: string[]) =>
  b.evaluate<FieldState>(`(() => {
    const c = document.querySelector('main form [name=' + JSON.stringify(${JSON.stringify(name)}) + ']');
    const described = (c.getAttribute('aria-describedby') ?? '').split(/\\s+/).filter(Boolean).map((id) => document.getElementById(id)).filter(Boolean);
    return {
      invalid: c.getAttribute('aria-invalid'),
      described: described.map((e) => e.textContent.trim()),
      messages: ${JSON.stringify(messages)}.map((message) => {
        const e = described.find((x) => x.textContent.includes(message));
        if (!e || !e.getClientRects().length) return null;
        const after = Boolean(c.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
        const range = document.createRange();
        range.setStartAfter(c.closest('label') ?? c);
        if (after) range.setEndBefore(e);
        return { after, between: range.toString().trim() };
      }),
    };
  })()`);

export interface Stop {
  index: number;
  outlined: boolean;
}

/** Presses Tab from the top until focus leaves the page or comes round again. A date input takes several presses. */
export async function tabThrough(b: Browser, limit = 500) {
  const stops: Stop[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < limit; i += 1) {
    await b.press('Tab');
    const stop = await b.evaluate<Stop | null>(`(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      const style = getComputedStyle(e);
      return { index: [...document.querySelectorAll('*')].indexOf(e), outlined: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 };
    })()`);
    if (!stop) break;
    if (stop.index === stops.at(-1)?.index) continue;
    if (seen.has(stop.index)) break;
    seen.add(stop.index);
    stops.push(stop);
  }
  return stops;
}

export const FOCUSABLE = `[...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
  .filter((e) => !e.disabled && !e.closest('[inert]') && ${SHOWN}(e)).map((e) => [...document.querySelectorAll('*')].indexOf(e))`;

export const levels = (b: Browser) =>
  b.evaluate<number[]>(`[...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => Number(h.tagName[1]))`);

export const quoted = (value: string) => value.replace(/'/g, "''");
export const staffName = (w: World, role: Role) => (w.staff[role].person as unknown as { name: string }).name;
