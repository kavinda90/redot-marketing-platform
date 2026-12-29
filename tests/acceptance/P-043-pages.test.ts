// P-043 criteria 1, 2, 5, 7 and 10: the client page, as served and as used in a headless Chrome.
/* eslint-disable @typescript-eslint/no-explicit-any -- briefs here are deliberately wrong in shape */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import { closeWorld, minimal, openTab, page, world, type Tab, type World } from './P-003-helpers';
import { addVersion, answersOf, client, newest, save } from './P-040-helpers';
import { audits, breakAudit, briefId, rows } from './P-043-helpers';

let w: World;
let tab: Tab;
beforeAll(async () => {
  w = await world('p043pages');
  tab = await openTab(w, 'approver');
}, 500_000);
afterAll(async () => {
  await tab?.close();
  await closeWorld(w);
}, 60_000);

type Role = 'owner' | 'approver' | 'viewer';
const BUTTON = /<button[^>]*>\s*Confirm brief\s*<\/button>/i;
const editLink = (id: string, html: string) => new RegExp(`<a[^>]*href="/clients/${id}/edit"[^>]*>`).exec(html)?.[0];
const see = (id: string, as: Role = 'approver') => page(w, `/clients/${id}`, as);
const confirmAt = (id: string, when: string, version = 1) =>
  sql(w.stack.owner, `update client_briefs set confirmed_by = '${w.staff.owner.person.id}', confirmed_at = '${when}' where client_id = '${id}' and version = ${version}`);

describe('criterion 1: a complete, unconfirmed brief', () => {
  test.each(['approver', 'owner'] as const)('criterion 1: an %s sees the button, the version and that it locks', async (as) => {
    const { id, data } = await client(w);
    await addVersion(w, id, 2, data);
    const { html, text } = await see(id, as);
    expect(html).toMatch(BUTTON);
    expect(text).toMatch(/this is version 2\b/i);
    expect(text).toMatch(/confirming locks this version/i);
    // Only one red button: Edit brief is second choice while Confirm shows.
    expect(editLink(id, html)).toBeTruthy();
    expect(editLink(id, html)).not.toMatch(/\bprimary\b/);
  });

  test('criterion 1: a viewer sees no button', async () => {
    const { id } = await client(w);
    const { html, text } = await see(id, 'viewer');
    expect(html).not.toMatch(/Confirm brief/i);
    expect(text).toMatch(/version 1 is waiting for an owner or approver to confirm it/i);
  });
});

describe('criterion 2: a confirmed brief', () => {
  test.each(['approver', 'owner', 'viewer'] as const)('criterion 2: the page tells an %s who and when, and offers neither Edit nor Confirm', async (as) => {
    const { id } = await client(w, { timezone: 'Asia/Colombo' });
    await confirmAt(id, '2026-12-28T08:35:00Z');
    const { html, text } = await see(id, as);
    expect(text).toContain(`Version 1 was confirmed by ${w.staff.owner.person.name} on 28 December 2026 at 14:05 (Asia/Colombo).`);
    expect(html).not.toMatch(BUTTON);
    expect(editLink(id, html)).toBeUndefined();
    expect(html).toMatch(/<h2[^>]*>Confirmed brief<\/h2>/);
    expect(html).not.toMatch(/Draft brief<\/h2>/);
  });

  test('criterion 2: an old confirmed brief that lacks answers offers nothing either', async () => {
    const { id } = await client(w, { brief: minimal().brief });
    await confirmAt(id, '2026-12-01T12:00:00Z');
    const { html, text } = await see(id);
    expect(text).toMatch(/was confirmed by/i);
    expect(html).not.toMatch(BUTTON);
    expect(editLink(id, html)).toBeUndefined();
    expect(text).not.toMatch(/complete the brief before/i);
  });
});

describe('criterion 7: a brief that is not ready', () => {
  test('criterion 7: missing answers are listed, with no button', async () => {
    const { id } = await client(w, { brief: minimal().brief });
    const { html, text } = await see(id);
    expect(html).not.toMatch(BUTTON);
    expect(html).toMatch(/<li[^>]*>Industry/i);
    expect(text).toContain('Complete the brief before confirming it.');
    expect(editLink(id, html)).toMatch(/\bprimary\b/);
    expect((await see(id, 'viewer')).text).toContain('The brief must be completed before it can be confirmed.');
  });

  test('criterion 7: saved answers that are not accepted are listed, without raw paths', async () => {
    const { id, data } = await client(w);
    const bad: any = structuredClone(data);
    bad.channels.available = ['tiktok'];
    bad.business.website = 'ftp://bakery.example';
    await addVersion(w, id, 2, bad);
    const { html, text } = await see(id);
    expect(html).not.toMatch(BUTTON);
    expect(text).toContain('Nothing is missing.');
    expect(text).toContain('Complete the brief before confirming it.');
    const listed = /These saved answers are not accepted:[\s\S]*?<ul[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
    expect(listed.match(/<li\b/g), listed).toHaveLength(2);
    expect(listed).toMatch(/website/i);
    expect(listed).toMatch(/channels/i);
    expect(listed.replace(/<[^>]+>/g, ' ')).not.toMatch(/channels\.available|business\.website|available\.0/);
  });
});

// ---------------------------------------------------------------- in the browser
const PRESS = `[...document.querySelectorAll('button')].find((b) => /^\\s*Confirm brief\\s*$/.test(b.textContent))`;
const hasButton = () => tab.evaluate<boolean>(`Boolean(${PRESS})`);
async function open(id: string) {
  await tab.goto(`/clients/${id}`);
  await tab.waitFor('the button to be ready', () =>
    tab.evaluate<boolean>(`(() => { const b = ${PRESS}; return Boolean(b) && Object.keys(b).some((k) => k.startsWith('__react')); })()`),
  );
}
const press = () => tab.evaluate(`${PRESS}.click()`);
const shows = (what: RegExp) => tab.waitFor(`the page to say ${what}`, async () => what.test(await tab.text()));

describe('pressing Confirm brief', () => {
  test('criterion 2: the page reloads and says who confirmed it, with neither Edit nor Confirm', async () => {
    const { id } = await client(w);
    await open(id);
    await tab.evaluate('window.p043before = true');
    await press();
    await shows(new RegExp(`Version 1 was confirmed by ${w.staff.approver.person.name} on `));
    expect(await tab.evaluate('window.p043before ?? null'), 'a full page load').toBeNull();
    expect(await hasButton()).toBe(false);
    expect(await tab.evaluate(`Boolean(document.querySelector('a[href="/clients/${id}/edit"]'))`)).toBe(false);
    expect((await rows(w, id))[0]!.confirmed_by).toBe(w.staff.approver.person.id);
    expect(await audits(w.stack.owner, id)).toHaveLength(1);
  }, 60_000);

  test('criterion 5: after someone else saved, nothing is confirmed and the page links to the newest version', async () => {
    const { id, data } = await client(w);
    await open(id);
    const theirs: any = answersOf(data);
    theirs.brand.voice = 'Saved by them';
    await save(w, id, 1, theirs, { as: 'owner' });
    await press();
    await shows(/The brief has changed since you opened this page, so nothing was confirmed\./);
    expect((await newest(w, id)).confirmed_by).toBeNull();
    expect((await rows(w, id))[0]!.confirmed_by).toBeNull();
    expect(await hasButton()).toBe(false);
    await tab.evaluate(`[...document.querySelectorAll('a')].find((a) => /see the newest version/i.test(a.textContent)).click()`);
    await shows(/Saved by them/);
    await shows(/This is version 2/);
    expect(await hasButton()).toBe(true);
  }, 60_000);

  test('criterion 10: when no reply comes, the page says it may have been confirmed, and pressing again works', async () => {
    const { id } = await client(w);
    const brief = await briefId(w, id);
    await open(id);
    // The request reaches the server; only the reply is lost.
    await tab.evaluate(`(() => {
      const real = window.fetch;
      window.fetch = async (url, options) => {
        // Next.js fetches links in the background; only the confirm request is this test's.
        if (!String(url).endsWith('/api/clients/${id}/confirm')) return real(url, options);
        window.p043sent = String(options.body);
        await real(url, options);
        window.fetch = real;
        throw new TypeError('Failed to fetch');
      };
    })()`);
    await press();
    await shows(/No reply came, so this brief may have been confirmed\. It is safe to confirm it again\./);
    // It names the brief shown, and nothing else.
    expect(JSON.parse(await tab.evaluate<string>('window.p043sent'))).toEqual({ briefId: brief });
    expect(await hasButton()).toBe(true);
    await press();
    await shows(/was confirmed by/);
    expect(await audits(w.stack.owner, id)).toHaveLength(1);
  }, 60_000);

  test('criterion 10: after a 503 the page says it is safe to confirm again, and it is', async () => {
    const { id } = await client(w);
    await open(id);
    await breakAudit(w, async () => {
      await press();
      await shows(/may have been confirmed\. It is safe to confirm it again\./);
      expect(await tab.text()).not.toMatch(/broken|prisma|postgres/i);
    });
    await tab.waitFor('the button to be usable', () => tab.evaluate<boolean>(`!${PRESS}.disabled`));
    await press();
    await shows(/was confirmed by/);
    expect(await audits(w.stack.owner, id)).toHaveLength(1);
  }, 60_000);
});
