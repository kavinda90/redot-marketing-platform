// P-003 criteria 1, 5, 7, 8, 10 and 11: the pages, read over HTTP and used in a headless Chrome.
/* eslint-disable @typescript-eslint/no-explicit-any -- requests here are deliberately wrong in shape */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import {
  closeWorld, create, fullBrief, minimal, openTab, page, saved, submission, totals, world, type Tab, type World,
} from './P-003-helpers';

let w: World;
beforeAll(async () => {
  w = await world('pages');
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

describe('criterion 10: list and client page', () => {
  test('criterion 10: /clients lists every client by name with its status', async () => {
    const a = await create(w, submission({ name: 'Alpha Listed' }));
    const b = await create(w, submission({ name: 'Bravo Listed' }));
    await sql(w.stack.owner, `update clients set status = 'ended' where id = '${b.id}'`);
    const list = await page(w, '/clients');
    expect(list.status).toBe(200);
    expect(list.text).toMatch(/Alpha Listed\W+onboarding/i);
    expect(list.text).toMatch(/Bravo Listed\W+ended/i);
    expect(list.html).toContain(`/clients/${a.id}`);
    expect(list.html).toContain(`/clients/${b.id}`);
  });

  test("criterion 10: a client page shows its own brief and posts, and nothing of another client's", async () => {
    const make = (tag: string) => {
      const brief = fullBrief(`${tag}answer`);
      return create(w, submission({ name: `${tag}name`, brief, pastPosts: [`${tag}post one`, `${tag}post two`] }));
    };
    const a = await make('AAAclient');
    const b = await make('BBBclient');
    for (const [mine, id, other] of [['AAAclient', a.id, 'BBBclient'], ['BBBclient', b.id, 'AAAclient']] as const) {
      const got = await page(w, `/clients/${id}`);
      expect(got.status).toBe(200);
      for (const part of ['name', 'answer', 'post one', 'post two']) expect(got.html).toContain(`${mine}${part}`);
      expect(got.html).not.toContain(other);
    }
  });

  test('criterion 10: a client page lists the missing required answers', async () => {
    const empty = await create(w, minimal());
    const complete = await create(w);
    const gaps = (await page(w, `/clients/${empty.id}`)).text;
    const full = (await page(w, `/clients/${complete.id}`)).text;
    expect(gaps).toMatch(/missing/i);
    // Wording is free, so only check that each missing section is named, as words or as a path.
    for (const what of [/sell/i, /industry/i, /market/i, /outcome/i, /deadline/i, /audience/i, /offer/i, /voice/i, /avoid/i, /channel/i, /tracking/i, /banned/i, /regulated/i, /approvals/i, /budget/i]) {
      expect(gaps).toMatch(what);
    }
    expect(gaps).not.toEqual(full);
    expect(full).not.toMatch(/\b(approvals.per.week|banned.claims) (is )?missing/i);
  });

  test.each([
    ['an unknown id', randomUUID()],
    ['a malformed id', 'not-a-uuid'],
    ['an injection', "1'%20or%20'1'='1"],
    ['a very long id', 'a'.repeat(2_000)],
  ])('criterion 10: %s gives 404', async (_what, id) => {
    // The list proves the route group exists, so this 404 is not just a missing feature.
    expect((await page(w, '/clients')).status).toBe(200);
    expect((await page(w, `/clients/${id}`)).status).toBe(404);
  });
});

describe('criterion 11: markup is text', () => {
  test('criterion 11: HTML and script in any field are shown as plain text and never run', async () => {
    const evil = (where: string) => `<img src=x onerror="window.pwned=1">${where}</script><script>window.pwned=1</script>`;
    const brief: any = fullBrief();
    brief.business = { ...brief.business, what_they_sell: evil('sell'), markets: [evil('market')] };
    brief.offers = [{ name: evil('offer'), details: evil('details') }];
    brief.brand = { voice: evil('voice'), avoid: [evil('avoid')] };
    const got = await create(w, submission({ name: evil('name'), brief, pastPosts: [evil('post')] }));
    const tab = await openTab(w, 'viewer');
    try {
      for (const path of ['/clients', `/clients/${got.id}`]) {
        await tab.goto(path);
        const text = await tab.text();
        expect(text).toContain(evil('name'));
        if (path !== '/clients') for (const where of ['sell', 'market', 'offer', 'details', 'voice', 'avoid', 'post']) expect(text).toContain(evil(where));
        expect(await tab.evaluate('window.pwned ?? null')).toBeNull();
        expect(await tab.evaluate(`document.querySelectorAll('img[onerror]').length`)).toBe(0);
      }
    } finally {
      await tab.close();
    }
  }, 60_000);
});

describe('the form', () => {
  let tab: Tab;
  beforeAll(async () => {
    tab = await openTab(w, 'approver');
  }, 60_000);
  afterAll(() => tab?.close());

  const NAME = /^(client |business |company )?name\b/;
  async function fillRequired(name: string) {
    await tab.goto('/clients/new');
    await tab.fill(NAME, name);
    await tab.fill(/website/, 'https://form.example');
    await tab.fill(/time.?zone/, 'America/Vancouver');
    await tab.fill(/currency/, 'CAD');
  }
  const idOf = (name: string) => sql(w.stack.owner, `select coalesce(string_agg(id::text, ','), '') from clients where name = '${name}'`);
  const onClientPage = () => tab.waitFor('the client page', async () => /^\/clients\/[0-9a-f-]{36}$/.test(await tab.path()));

  test('criterion 1: submitting the form saves the client and goes to its page', async () => {
    await fillRequired('Form Bakery');
    await tab.submit();
    await onClientPage();
    expect(await tab.path()).toBe(`/clients/${await idOf('Form Bakery')}`);
  }, 60_000);

  test('criterion 2: untouched answers, including yes/no ones, are not saved as answers', async () => {
    await fillRequired('Untouched Bakery');
    await tab.submit();
    await onClientPage();
    const got = await saved(w, await idOf('Untouched Bakery'));
    const data = { ...got.briefs[0]!.data };
    delete data.sources;
    expect(data).toEqual({ business: { website: 'https://form.example' }, budget: { currency: 'CAD' } });
    expect(got.assets).toEqual([]);
  }, 60_000);

  test('criterion 5: after a refusal, what was typed stays in the form', async () => {
    const before = await totals(w);
    await fillRequired('Kept Bakery');
    await tab.fill(/website/, 'ftp://kept.example');
    const shown = new Set((await tab.text()).split('\n'));
    await tab.submit();
    // Wording and markup are free: a line that was not there before must speak about the website.
    await tab.waitFor('a message about the website', async () =>
      (await tab.text()).split('\n').some((line) => !shown.has(line) && /web ?(site|address)|https?\b/i.test(line)),
    );
    expect(await tab.path()).toBe('/clients/new');
    expect(await tab.value(NAME)).toBe('Kept Bakery');
    expect(await tab.value(/website/)).toBe('ftp://kept.example');
    expect(await tab.value(/time.?zone/)).toBe('America/Vancouver');
    expect(await totals(w)).toBe(before);
  }, 60_000);

  test('criteria 7 and 8: a failed save keeps the form and its id, so trying again creates one client', async () => {
    await fillRequired('Retry Bakery');
    // Saves on the server, then loses the reply, as a timeout would.
    await tab.evaluate(`(() => {
      const real = window.fetch;
      window.ids = [];
      let first = true;
      window.fetch = async (url, options) => {
        window.ids.push(JSON.parse(options.body).submissionId);
        sessionStorage.setItem('ids', JSON.stringify(window.ids));
        const response = await real(url, options);
        if (!first) return response;
        first = false;
        return new Response(JSON.stringify({ message: 'It may not have saved. Send it again.' }), { status: 503 });
      };
    })()`);
    await tab.submit();
    await tab.waitFor('the failure message', async () => /may not have (been )?saved/i.test(await tab.text()));
    expect(await tab.value(NAME)).toBe('Retry Bakery');
    await tab.waitFor('the button to be ready again', () => tab.evaluate<boolean>(`!document.querySelector('button[type=submit]:disabled')`));
    await tab.submit();
    const sentIds = () => tab.evaluate<string[]>(`JSON.parse(sessionStorage.getItem('ids') ?? '[]')`);
    await tab.waitFor('the second request', async () => (await sentIds()).length === 2);
    await tab.waitFor('the already-saved message', async () => /already (been )?saved/i.test(await tab.text()));
    expect(await tab.text()).toMatch(/check/i);
    const sent = await sentIds();
    expect(sent[1]).toBe(sent[0]);
    const ids = await idOf('Retry Bakery');
    expect(ids).toBe(sent[0]);
  }, 60_000);

  test('criterion 7: each load of the form is a new submission', async () => {
    for (let i = 0; i < 2; i += 1) {
      await fillRequired('Reloaded Bakery');
      await tab.submit();
      await onClientPage();
    }
    expect((await idOf('Reloaded Bakery')).split(',')).toHaveLength(2);
  }, 60_000);
});
