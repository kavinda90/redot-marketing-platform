// P-040 criteria 2 to 4 and 7 to 15: the save route, over HTTP against the built app and a real database.
/* eslint-disable @typescript-eslint/no-explicit-any -- requests here are deliberately wrong in shape */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sleep, sql } from './P-001-helpers';
import { closeWorld, fullBrief, minimal, page, world, type World } from './P-003-helpers';
import {
  addRun, addVersion, answersOf, client, confirm, everyBrief, newest, save, send, suggest, versions,
} from './P-040-helpers';

let w: World;
beforeAll(async () => {
  w = await world('p040api');
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

/** A change to a copy of the saved answers. */
function changed(data: Record<string, any>, edit: (b: any) => void) {
  const brief = answersOf(data);
  edit(brief);
  return brief;
}
const voice = (data: Record<string, any>, text: string) => changed(data, (b) => (b.brand.voice = text));

/** The request must be refused and no brief row of any client may change. */
async function refused(id: string, body: unknown, status: number, options = {}) {
  const before = await everyBrief(w);
  const reply = await send(w, id, body, options);
  expect(reply.status, reply.text.slice(0, 500)).toBe(status);
  expect(await everyBrief(w)).toBe(before);
  return reply;
}

describe('criterion 2: a change is a new version', () => {
  test.each(['approver', 'owner'] as const)('criterion 2: an %s adds one unconfirmed version and leaves the first as it was', async (as) => {
    const { id, data } = await client(w);
    const first = (await versions(w, id))[0];
    await save(w, id, 1, voice(data, 'Bold'), { as });
    const all = await versions(w, id);
    expect(all.map((v) => v.version)).toEqual([1, 2]);
    expect(all[0]).toEqual(first);
    expect(all[1]).toMatchObject({ confirmed_by: null, confirmed_at: null });
    expect(answersOf(all[1]!.data)).toEqual(voice(data, 'Bold'));
    await save(w, id, 2, voice(data, 'Calm'), { as });
    expect((await versions(w, id)).slice(0, 2)).toEqual(all);
  });
});

describe('criterion 3: clearing and keeping', () => {
  test('criterion 3: an answer left out of the request is removed, with its source', async () => {
    const { id, data } = await client(w);
    const next = await save(w, id, 1, changed(data, (b) => {
      delete b.brand.voice;
      delete b.capacity;
      b.goal.metric = '   ';
    }));
    expect(next.data.brand).not.toHaveProperty('voice');
    expect(next.data).not.toHaveProperty('capacity');
    expect(next.data.goal).not.toHaveProperty('metric');
    for (const path of ['brand.voice', 'capacity.approvals_per_week', 'goal.metric']) {
      expect(next.data.sources).not.toHaveProperty([path]);
    }
  });

  test('criterion 3: everything but the website and currency can be removed', async () => {
    const { id } = await client(w);
    const next = await save(w, id, 1, minimal().brief);
    expect(answersOf(next.data)).toEqual(minimal().brief);
    expect(Object.keys(next.data.sources).sort()).toEqual(['budget.currency', 'business.website']);
  });
});

describe('criterion 4: sources', () => {
  test('criterion 4: an unchanged answer keeps its source; a changed or new one is staff', async () => {
    const { id, data } = await client(w);
    const marked = {
      ...data,
      sources: { ...data.sources, 'business.industry': 'website', 'brand.voice': 'website', 'goal.metric': 'client' },
    };
    await addVersion(w, id, 2, marked);
    const next = await save(w, id, 2, changed(data, (b) => {
      b.brand.voice = 'Changed';
      b.business.competitors = ['Other Bakery'];
    }));
    expect(next.data.sources).toEqual({
      ...marked.sources,
      'brand.voice': 'staff',
      'business.competitors': 'staff',
    });
  });

  test('criterion 4: an answer equal to the current suggestion, after trimming, is website', async () => {
    const { id } = await client(w, { brief: minimal().brief });
    await addRun(w, id, {
      'business.industry': suggest('Bakery'),
      'brand.languages': suggest(['English', 'French'], 'English and French'),
      'brand.voice': suggest('Friendly'),
      'audience.0.who': suggest('Families'),
    });
    const next = await save(w, id, 1, {
      ...minimal().brief,
      business: { ...minimal().brief.business, industry: '  Bakery \n' },
      brand: { languages: ['English', 'French'], voice: 'Friendly and warm' },
    });
    expect(next.data.sources).toMatchObject({
      'business.industry': 'website',
      'brand.languages': 'website',
      'brand.voice': 'staff',
      'business.website': 'staff',
    });
    // A suggestion not used is not saved.
    expect(next.data).not.toHaveProperty('audience');
  });

  test('criterion 4: only a suggestion that would be shown counts: latest run, quote on the page, question open', async () => {
    const { id, data } = await client(w, {
      brief: { ...minimal().brief, brand: { voice: 'Warm' } },
    });
    await addRun(w, id, { 'business.industry': suggest('Older') });
    await addRun(w, id, {
      'business.what_they_sell': suggest('Cakes', 'We bake wedding cakes'),
      'brand.voice': suggest('Answered already'),
    });
    const next = await save(w, id, 1, changed(data, (b) => {
      b.business.industry = 'Older';
      b.business.what_they_sell = 'Cakes';
      b.brand.voice = 'Answered already';
    }));
    expect(next.data.sources).toMatchObject({
      'business.industry': 'staff',
      'business.what_they_sell': 'staff',
      'brand.voice': 'staff',
    });
  });

  test('criterion 4: a website source stays after a newer run suggests something else', async () => {
    const { id, data } = await client(w, { brief: minimal().brief });
    await addRun(w, id, { 'business.industry': suggest('Bakery') });
    const second = await save(w, id, 1, changed(data, (b) => (b.business.industry = 'Bakery')));
    await addRun(w, id, { 'business.industry': suggest('Cafe') });
    const third = await save(w, id, 2, changed(second.data, (b) => (b.brand = { voice: 'Warm' })));
    expect(third.data.sources['business.industry']).toBe('website');
  });

  test.each([
    ['inside the brief', (b: any) => (b.brief.sources = { 'business.website': 'website' })],
    ['beside the brief', (b: any) => (b.sources = { 'business.website': 'website' })],
    ['as an empty object', (b: any) => (b.brief.sources = {})],
  ])('criterion 4: a request with sources %s is refused', async (_what, edit) => {
    const { id, data } = await client(w);
    const body = { version: 1, brief: voice(data, 'Bold') };
    edit(body);
    await refused(id, body, 400);
  });
});

describe('criterion 7: an explicit none', () => {
  test('criterion 7: [] is kept for things to avoid and banned claims, shown as none and not listed as missing', async () => {
    const { id, data } = await client(w);
    const next = await save(w, id, 1, changed(data, (b) => {
      b.brand.avoid = [];
      b.rules.banned_claims = [];
    }));
    expect(next.data.brand.avoid).toEqual([]);
    expect(next.data.rules.banned_claims).toEqual([]);
    expect(next.data.sources).toMatchObject({ 'brand.avoid': 'staff', 'rules.banned_claims': 'staff' });
    const seen = await page(w, `/clients/${id}`);
    // One block per answer of the draft brief, wherever its source is put.
    const draft = /<h2[^>]*>Draft brief<\/h2>([\s\S]*?)<h2/.exec(seen.html)?.[1] ?? '';
    const blocks = draft.split(/<dt\b/).map((part) => part.replace(/^[^>]*>|<[^>]*>/g, ' ').trim());
    for (const name of ['brand avoid', 'rules banned claims']) {
      expect(blocks.find((block) => block.startsWith(name)), name).toMatch(/\bnone\b/i);
    }
    expect(seen.text).toMatch(/nothing is missing/i);
    // It survives the next save.
    const third = await save(w, id, 2, voice(next.data, 'Bold'));
    expect(third.data.brand.avoid).toEqual([]);
    expect(third.data.rules.banned_claims).toEqual([]);
  });

  test('criterion 7: left blank, or a list of blank lines, they stay missing', async () => {
    const { id, data } = await client(w);
    const next = await save(w, id, 1, changed(data, (b) => {
      b.brand.avoid = ['', '  '];
      delete b.rules.banned_claims;
    }));
    expect(next.data.brand).not.toHaveProperty('avoid');
    expect(next.data.rules).not.toHaveProperty('banned_claims');
    const { html } = await page(w, `/clients/${id}`);
    expect(html).toMatch(/<li[^>]*>brand avoid/i);
    expect(html).toMatch(/<li[^>]*>rules banned claims/i);
  });

  test('criterion 7: [] for any other list counts as unanswered', async () => {
    const { id, data } = await client(w);
    const next = await save(w, id, 1, changed(data, (b) => {
      b.business.markets = [];
      b.channels.available = [];
      b.brand.languages = [];
      b.rules.industry_rules = [];
    }));
    expect(next.data.business).not.toHaveProperty('markets');
    expect(next.data).not.toHaveProperty('channels');
    expect(next.data.brand).not.toHaveProperty('languages');
    expect(next.data.rules).not.toHaveProperty('industry_rules');
  });
});

describe('criterion 8: two people', () => {
  test('criterion 8: in sequence, the second save on the same version gets 409 and adds nothing', async () => {
    const { id, data } = await client(w);
    await save(w, id, 1, voice(data, 'First'));
    const reply = await refused(id, { version: 1, brief: voice(data, 'Second') }, 409, { as: 'owner' });
    expect(reply.json.message).toMatch(/changed/i);
    expect((await newest(w, id)).data.brand.voice).toBe('First');
  });

  test('criterion 8: a version that does not exist yet gets 409', async () => {
    const { id, data } = await client(w);
    await refused(id, { version: 7, brief: voice(data, 'Ahead') }, 409);
  });

  test('criterion 8: at once, one gets 201 and the others 409', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { id, data } = await client(w);
      const replies = await Promise.all(
        Array.from({ length: 6 }, (_, i) => send(w, id, { version: 1, brief: voice(data, `Person ${i}`) })),
      );
      expect(replies.map((r) => r.status).sort(), replies.map((r) => r.text).join()).toEqual([201, 409, 409, 409, 409, 409]);
      const all = await versions(w, id);
      expect(all).toHaveLength(2);
      expect(all[1]!.data.brand.voice).toBe(`Person ${replies.findIndex((r) => r.status === 201)}`);
    }
  }, 60_000);
});

describe('criterion 9: the same save again', () => {
  test('criterion 9: sent again, it gets 200 alreadySaved and adds no row', async () => {
    const { id, data } = await client(w, { brief: minimal().brief });
    await addRun(w, id, { 'business.industry': suggest('Bakery') });
    const body = { version: 1, brief: changed(data, (b) => (b.business.industry = 'Bakery')) };
    expect((await send(w, id, body)).status).toBe(201);
    const before = await everyBrief(w);
    for (const as of ['approver', 'owner'] as const) {
      const reply = await send(w, id, body, { as });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ version: 2, alreadySaved: true });
    }
    expect(await everyBrief(w)).toBe(before);
  });

  test('criterion 9: saving with nothing changed gets 200 and adds no row', async () => {
    const brief: any = fullBrief();
    brief.brand.voice = 'Two\nlines';
    brief.offers.push({ name: 'Second', details: 'More', valid_until: '2027-01-31' });
    const { id, data } = await client(w, { brief });
    const reply = await refused(id, { version: 1, brief: answersOf(data) }, 200);
    expect(reply.json).toEqual({ version: 1, alreadySaved: true });
  });

  test('criterion 9: sent many times at once, one row is added', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { id, data } = await client(w);
      const body = { version: 1, brief: voice(data, 'Once') };
      const replies = await Promise.all(Array.from({ length: 6 }, () => send(w, id, body)));
      expect(replies.map((r) => r.status).sort(), replies.map((r) => r.text).join()).toEqual([200, 200, 200, 200, 200, 201]);
      for (const reply of replies) expect(reply.json.version).toBe(2);
      expect(await versions(w, id)).toHaveLength(2);
    }
  }, 60_000);
});

describe('criterion 10: a confirmed brief', () => {
  test('criterion 10: every save gets 409, changed or not', async () => {
    const { id, data } = await client(w);
    await confirm(w, id);
    await refused(id, { version: 1, brief: voice(data, 'Late') }, 409);
    await refused(id, { version: 1, brief: answersOf(data) }, 409);
  });

  test('criterion 10: neither page offers editing', async () => {
    const { id } = await client(w);
    expect((await page(w, `/clients/${id}`)).html).toContain(`/clients/${id}/edit`);
    expect((await page(w, `/clients/${id}/edit`)).html).toContain('<textarea');
    await confirm(w, id);
    expect((await page(w, `/clients/${id}`)).html).not.toContain(`/clients/${id}/edit`);
    expect((await page(w, `/clients/${id}/edit`)).html).not.toContain('<textarea');
  });
});

describe('criterion 11: bad answers get 400 with a message per field', () => {
  const cases: [string, (b: any) => void, RegExp][] = [
    ['no website', (b) => delete b.brief.business.website, /website/],
    ['an ftp website', (b) => (b.brief.business.website = 'ftp://bakery.example'), /website/],
    ['a javascript website', (b) => (b.brief.business.website = 'javascript:alert(1)'), /website/],
    ['a website with a password', (b) => (b.brief.business.website = 'https://me:pw@bakery.example'), /website/],
    ['no currency', (b) => delete b.brief.budget.currency, /currency/],
    ["a currency other than the client's", (b) => (b.brief.budget.currency = 'USD'), /currency/],
    ['an impossible deadline', (b) => (b.brief.goal.deadline = '2027-02-30'), /deadline/],
    ['an unknown channel', (b) => (b.brief.channels.available = ['tiktok']), /channels/],
    ['an unknown brief field', (b) => (b.brief.business.password = 'x'), /password|business/],
    ['an unknown top field', (b) => (b.name = 'Renamed'), /name/],
    ['a negative budget', (b) => (b.brief.budget.monthly_ads_cents = -1), /monthly_ads_cents|budget/],
    ['an over-limit budget', (b) => (b.brief.budget.monthly_ads_cents = 2_147_483_648), /monthly_ads_cents|budget/],
    ['a NUL', (b) => (b.brief.brand.voice = 'a\u0000b'), /voice/],
    ['an unpaired surrogate', (b) => (b.brief.brand.voice = 'a\ud800b'), /voice/],
    ['an answer of 5,001 characters', (b) => (b.brief.brand.voice = 'x'.repeat(5_001)), /voice/],
    ['51 list items', (b) => (b.brief.business.markets = Array(51).fill('x')), /markets/],
    ['51 offers', (b) => (b.brief.offers = Array(51).fill({ name: 'n' })), /offers/],
    ['a number for a text', (b) => (b.brief.brand.voice = 7), /voice/],
    ['a brief that is a list', (b) => (b.brief = []), /brief/],
    ['no brief', (b) => delete b.brief, /brief/],
    ['no version', (b) => delete b.version, /version/],
    ['version 0', (b) => (b.version = 0), /version/],
    ['version -1', (b) => (b.version = -1), /version/],
    ['version 1.5', (b) => (b.version = 1.5), /version/],
    ['version as text', (b) => (b.version = '1'), /version/],
    ['version null', (b) => (b.version = null), /version/],
  ];
  test.each(cases)('criterion 11: %s', async (_what, edit, field) => {
    const { id, data } = await client(w);
    const body: any = { version: 1, brief: answersOf(data) };
    edit(body);
    const reply = await refused(id, body, 400);
    const fields = reply.json.fields ?? {};
    expect(Object.keys(fields).join(' '), reply.text).toMatch(field);
    for (const message of Object.values(fields)) expect(message.length).toBeGreaterThan(0);
  });

  test.each([
    ['malformed JSON', () => '{"version":'],
    ['nothing', () => ''],
    ['null', () => 'null'],
    ['deep nesting', () => `{"version":1,"brief":{"business":{"markets":${'['.repeat(100_000)}${']'.repeat(100_000)}}}}`],
  ])('criterion 11: %s gets 400, and the app carries on', async (_what, body) => {
    const { id } = await client(w);
    const reply = await refused(id, body(), 400);
    expect(reply.json.message, reply.text.slice(0, 200)).toBeTruthy();
    expect((await page(w, '/clients')).status).toBe(200);
  });

  test('criterion 11: a version too large for the database is refused, not a server error', async () => {
    const { id, data } = await client(w);
    const before = await everyBrief(w);
    const reply = await send(w, id, { version: 1e20, brief: voice(data, 'Far ahead') });
    // It is a positive integer, so either refusal fits the spec.
    expect([400, 409], reply.text).toContain(reply.status);
    expect(await everyBrief(w)).toBe(before);
  });

  test('criterion 11: several wrong fields each get a message', async () => {
    const { id, data } = await client(w);
    const brief = changed(data, (b) => {
      b.business.website = 'nope';
      b.goal.deadline = 'soon';
    });
    const reply = await refused(id, { version: 0, brief }, 400);
    expect(Object.keys(reply.json.fields ?? {}).length).toBeGreaterThanOrEqual(3);
  });
});

describe('criterion 12: who may save', () => {
  test.each([
    ['signed out', { as: null }, 401],
    ['a viewer', { as: 'viewer' as const }, 403],
    ['a missing Origin', { origin: null }, 403],
    ['a foreign Origin', { origin: 'https://evil.test' }, 403],
    ['no Content-Length', { length: 'omit' as const }, 411],
  ])('criterion 12: %s is refused and nothing is saved', async (_what, options, status) => {
    const { id, data } = await client(w);
    await refused(id, { version: 1, brief: voice(data, 'No') }, status, options);
    // The same request from an approver works, so the refusal was not for another reason.
    await save(w, id, 1, voice(data, 'No'));
  });

  test('criterion 12: over 1 MB gets 413', async () => {
    const { id, data } = await client(w);
    await refused(id, JSON.stringify({ version: 1, brief: voice(data, 'Big') }) + ' '.repeat(1_100_000), 413);
  });

  test('criterion 12: an unknown or malformed client id gets 404', async () => {
    const { id, data } = await client(w);
    const body = { version: 1, brief: voice(data, 'Lost') };
    for (const bad of [randomUUID(), 'not-an-id', '1', "'%20or%201=1--"]) {
      await refused(bad, body, 404);
      expect((await page(w, `/clients/${bad}/edit`)).status, bad).toBe(404);
    }
    await save(w, id, 1, body.brief);
  });

  test('criterion 12: the edit page sends a viewer home and someone signed out to /sign-in', async () => {
    const { id } = await client(w);
    expect((await page(w, `/clients/${id}/edit`, 'owner')).status).toBe(200);
    for (const [as, path] of [['viewer', '/'], [null, '/sign-in']] as const) {
      const reply = await page(w, `/clients/${id}/edit`, as);
      expect(reply.status).toBeGreaterThanOrEqual(300);
      expect(reply.status).toBeLessThan(400);
      expect(new URL(reply.location, w.origin).pathname).toBe(path);
    }
  });

  test('criterion 12: only approvers and owners see the edit link', async () => {
    const { id } = await client(w);
    for (const as of ['approver', 'owner'] as const) {
      const { html } = await page(w, `/clients/${id}`, as);
      expect(html).toMatch(new RegExp(`<a[^>]*href="/clients/${id}/edit"[^>]*>\\s*Edit brief`, 'i'));
    }
    expect((await page(w, `/clients/${id}`, 'viewer')).html).not.toContain(`/clients/${id}/edit`);
  });
});

describe('criterion 13: the database fails', () => {
  test('criterion 13: a failed insert gets 503, and sending again works', async () => {
    const { id, data } = await client(w);
    const body = { version: 1, brief: voice(data, 'Retry') };
    await sql(w.stack.owner, `create function public.p040_fail() returns trigger language plpgsql as $$ begin raise exception 'broken'; end $$;
      grant execute on function public.p040_fail() to public;
      create trigger p040_fail before insert on client_briefs for each row execute function public.p040_fail()`);
    try {
      const reply = await refused(id, body, 503);
      expect(reply.json.message).toMatch(/may not have (been )?saved/i);
      expect(reply.text).not.toMatch(/broken|prisma|postgres/i);
    } finally {
      await sql(w.stack.owner, 'drop function public.p040_fail() cascade');
    }
    await save(w, id, 1, body.brief);
  });

  test.each([
    ['the client row is locked', (id: string) => `select 1 from clients where id = '${id}' for update`],
    ['the insert hangs', () => 'lock table client_briefs in exclusive mode'],
  ])('criterion 13: when %s the reply is 503 within 10 seconds, and sending again is safe', async (_what, lock) => {
    const { id, data } = await client(w);
    const body = { version: 1, brief: voice(data, 'Slow') };
    const holder = spawn('psql', [w.stack.owner, '-Xq', '-c', `begin; ${lock(id)}; select pg_sleep(30)`], { stdio: 'ignore' });
    try {
      await sleep(1_000);
      const reply = await send(w, id, body);
      expect(reply.status, reply.text).toBe(503);
      expect(reply.ms).toBeLessThan(10_000);
      expect(reply.json.message).toMatch(/may not have (been )?saved/i);
    } finally {
      holder.kill('SIGKILL');
      await sql(w.stack.owner, `select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and query like '%pg_sleep%' and pid <> pg_backend_pid()`);
    }
    await sleep(2_000);
    const again = await send(w, id, body);
    expect([200, 201], again.text).toContain(again.status);
    expect(await versions(w, id)).toHaveLength(2);
  }, 60_000);
});

test('criterion 14: another client’s suggestions and brief are never shown, used or changed', async () => {
  const mine = await client(w, { brief: minimal().brief });
  const theirs = await client(w, { brief: { ...minimal().brief, brand: { voice: 'SENTINELtheirvoice' } } });
  await addRun(w, theirs.id, { 'business.industry': suggest('SENTINELtheirs', 'SENTINELquote') }, 'SENTINELquote');
  const untouched = JSON.stringify(await versions(w, theirs.id));

  for (const path of [`/clients/${mine.id}`, `/clients/${mine.id}/edit`]) {
    const seen = await page(w, path);
    expect(seen.status).toBe(200);
    expect(seen.html).not.toContain('SENTINEL');
  }
  const next = await save(w, mine.id, 1, changed(mine.data, (b) => (b.business.industry = 'SENTINELtheirs')));
  expect(next.data.sources['business.industry']).toBe('staff');
  expect(JSON.stringify(await versions(w, theirs.id))).toBe(untouched);
  // Their newest version number says nothing about mine.
  await save(w, theirs.id, 1, changed(theirs.data, (b) => (b.brand.voice = 'Theirs again')));
  await save(w, mine.id, 2, changed(next.data, (b) => (b.brand = { voice: 'Mine' })));
});

describe('criterion 15: nothing logged, nothing called', () => {
  test('criterion 15: saving does not call the website', async () => {
    let connections = 0;
    const site = createServer((_req, res) => res.end('ok'));
    site.on('connection', () => (connections += 1));
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
    try {
      const { id, data } = await client(w);
      const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
      await save(w, id, 1, changed(data, (b) => (b.business.website = url)));
      await page(w, `/clients/${id}`);
      await page(w, `/clients/${id}/edit`);
      await sleep(1_000);
      expect(connections).toBe(0);
    } finally {
      site.close();
    }
  });

  test('criterion 15: logs hold no brief content, whether saved, stale, refused or failed', async () => {
    const { id, data } = await client(w);
    await save(w, id, 1, voice(data, 'SENTINELlogsaved'));
    await refused(id, { version: 1, brief: voice(data, 'SENTINELlogstale') }, 409);
    await refused(id, { version: 2, brief: voice(data, 'SENTINELlog'.repeat(600)) }, 400);
    await refused(id, '{"brief":"SENTINELlogbroken', 400);
    await sql(w.stack.owner, `create function public.p040_fail() returns trigger language plpgsql as $$ begin raise exception 'broken %', new.data; end $$;
      grant execute on function public.p040_fail() to public;
      create trigger p040_fail before insert on client_briefs for each row execute function public.p040_fail()`);
    try {
      await refused(id, { version: 2, brief: voice(data, 'SENTINELlogfailed') }, 503);
    } finally {
      await sql(w.stack.owner, 'drop function public.p040_fail() cascade');
    }
    await sleep(500);
    expect(w.app.proc.output()).not.toMatch(/SENTINELlog/i);
  });
});
