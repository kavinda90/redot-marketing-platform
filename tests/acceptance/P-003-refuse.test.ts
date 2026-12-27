// P-003 criteria 5, 6, 8, 9 and 13: what is refused, what fails safely and what is never logged or called.
/* eslint-disable @typescript-eslint/no-explicit-any -- requests here are deliberately wrong in shape */
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql, sleep } from './P-001-helpers';
import {
  closeWorld, create, fullBrief, minimal, page, post, saved, submission, totals, world, type Body, type World,
} from './P-003-helpers';

let w: World;
beforeAll(async () => {
  w = await world('refuse');
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

/** The request must be refused and nothing saved. */
async function refused(body: unknown, status = 400, options = {}) {
  const before = await totals(w);
  const reply = await post(w, body, options);
  expect(reply.status, reply.text.slice(0, 500)).toBe(status);
  expect(await totals(w)).toBe(before);
  return reply;
}

const edited = (edit: (b: any) => void): Body => {
  const body = submission({ pastPosts: ['a post'] });
  edit(body);
  return body;
};

describe('criterion 5: refused with 400 and a message per field', () => {
  // The last item is what the key in `fields` must mention.
  const cases: [string, (b: any) => void, RegExp][] = [
    ['no name', (b) => delete b.name, /name/],
    ['a blank name', (b) => (b.name = '   '), /name/],
    ['no website', (b) => delete b.brief.business.website, /website/],
    ['no timezone', (b) => delete b.timezone, /timezone/],
    ['no currency', (b) => delete b.brief.budget.currency, /currency/],
    ['an ftp website', (b) => (b.brief.business.website = 'ftp://bakery.example'), /website/],
    ['a javascript website', (b) => (b.brief.business.website = 'javascript:alert(1)'), /website/],
    ['a website that is only a scheme', (b) => (b.brief.business.website = 'https://'), /website/],
    ['a website with spaces', (b) => (b.brief.business.website = 'https://not a site'), /website/],
    ['a website with a user name', (b) => (b.brief.business.website = 'https://me@bakery.example'), /website/],
    ['a website with a password', (b) => (b.brief.business.website = 'https://me:pw@bakery.example'), /website/],
    ['an unknown timezone', (b) => (b.timezone = 'Mars/Olympus'), /timezone/],
    ['an unknown currency', (b) => (b.brief.budget.currency = 'ZZZ'), /currency/],
    ['an impossible deadline', (b) => (b.brief.goal.deadline = '2027-02-30'), /deadline/],
    ['an impossible offer date', (b) => (b.brief.offers[0].valid_until = '2027-13-01'), /valid_until/],
    ['an unknown channel', (b) => (b.brief.channels.available = ['tiktok']), /channels/],
    ['an unknown outcome', (b) => (b.brief.goal.outcome = 'fame'), /outcome/],
    ['an unknown top field', (b) => (b.status = 'active'), /status/],
    ['an unknown brief field', (b) => (b.brief.business.password = 'x'), /password|business/],
    ['a negative budget', (b) => (b.brief.budget.monthly_ads_cents = -1), /monthly_ads_cents|budget/],
    ['an over-limit budget', (b) => (b.brief.budget.monthly_ads_cents = 2_147_483_648), /monthly_ads_cents|budget/],
    ['a budget with half a cent', (b) => (b.brief.budget.monthly_ads_cents = 10.5), /monthly_ads_cents|budget/],
    ['a NUL in the name', (b) => (b.name = 'a\u0000b'), /name/],
    ['a NUL in a past post', (b) => (b.pastPosts = ['a\u0000b']), /pastPosts/],
    ['an unpaired surrogate', (b) => (b.brief.brand.voice = 'a\ud800b'), /voice/],
    ['a name of 201 characters', (b) => (b.name = 'x'.repeat(201)), /name/],
    ['an answer of 5,001 characters', (b) => (b.brief.brand.voice = 'x'.repeat(5_001)), /voice/],
    ['51 list items', (b) => (b.brief.business.markets = Array(51).fill('x')), /markets/],
    ['51 past posts', (b) => (b.pastPosts = Array(51).fill('x')), /pastPosts/],
    ['a past post of 20,001 characters', (b) => (b.pastPosts = ['x'.repeat(20_001)]), /pastPosts/],
    ['a number for a text', (b) => (b.brief.brand.voice = 7), /voice/],
    ['text for a list', (b) => (b.pastPosts = 'one'), /pastPosts/],
    ['a submission id that is not a UUID', (b) => (b.submissionId = 'abc'), /submissionId/],
  ];
  test.each(cases)('criterion 5: %s', async (_what, edit, field) => {
    const reply = await refused(edited(edit));
    const fields = reply.json.fields ?? {};
    expect(Object.keys(fields).join(' '), reply.text).toMatch(field);
    for (const message of Object.values(fields)) expect(message.length).toBeGreaterThan(0);
  });

  test('criterion 5: several wrong fields each get a message', async () => {
    const reply = await refused(edited((b) => {
      b.name = '';
      b.timezone = 'Nowhere';
      b.brief.business.website = 'nope';
    }));
    expect(Object.keys(reply.json.fields ?? {}).length).toBeGreaterThanOrEqual(3);
  });

  test('criterion 5: values exactly at each limit are accepted', async () => {
    const body = submission({ name: 'x'.repeat(200), pastPosts: ['y'.repeat(20_000), ...Array(49).fill('z')] });
    body.brief = fullBrief();
    body.brief.brand.voice = 'v'.repeat(5_000);
    body.brief.business.markets = Array(50).fill('m');
    body.brief.budget.monthly_ads_cents = 2_147_483_647;
    const got = await create(w, body);
    expect(got.assets).toHaveLength(50);
  });

  test('criterion 5: paired surrogates are ordinary text', async () => {
    const got = await create(w, submission({ name: 'Bakery 🥖' }));
    expect(got.clients[0]!.name).toBe('Bakery 🥖');
  });

  test.each([
    ['malformed JSON', '{"name":'],
    ['nothing', ''],
    ['null', 'null'],
    ['a list', '[]'],
    ['a text', '"hello"'],
    ['100,000 nested lists', '['.repeat(100_000) + ']'.repeat(100_000)],
    ['deep nesting in a field', `{"brief":{"business":{"markets":${'['.repeat(100_000)}${']'.repeat(100_000)}}}}`],
    ['deeply nested objects', `${'{"a":'.repeat(50_000)}1${'}'.repeat(50_000)}`],
  ])('criterion 5: %s gets 400, and the app carries on', async (_what, raw) => {
    const reply = await refused(raw);
    expect(reply.json.message, reply.text.slice(0, 200)).toBeTruthy();
    expect((await page(w, '/clients')).status).toBe(200);
  });
});

describe('criterion 6: size', () => {
  test('criterion 6: a body over 1 MB gets 413', async () => {
    await refused(submission({ pastPosts: Array(50).fill('x'.repeat(21_500)) }), 413);
  });

  test('criterion 6: padding does not hide the size', async () => {
    await refused(JSON.stringify(submission()) + ' '.repeat(1_100_000), 413);
  });

  test('criterion 6: a large body under 1 MB is accepted', async () => {
    await create(w, submission({ pastPosts: Array(48).fill('x'.repeat(19_000)) }));
  });

  test('criterion 6: a body without Content-Length gets 411', async () => {
    await refused(submission(), 411, { length: 'omit' });
  });
});

describe('criterion 9: who may submit', () => {
  test('criterion 9: signed out gets 401', async () => {
    await refused(submission(), 401, { as: null });
  });

  test('criterion 9: a viewer gets 403', async () => {
    await refused(submission(), 403, { as: 'viewer' });
  });

  test.each([
    ['missing', null],
    ['foreign', 'https://evil.test'],
    ['"null"', 'null'],
  ])('criterion 9: a %s Origin gets 403', async (_what, origin) => {
    await refused(submission(), 403, { origin });
  });

  test.each(['/clients', `/clients/${randomUUID()}`, '/clients/new'])('criterion 9: signed out, %s redirects to /sign-in', async (path) => {
    const reply = await page(w, path, null);
    expect(reply.status).toBeGreaterThanOrEqual(300);
    expect(reply.status).toBeLessThan(400);
    expect(new URL(reply.location, w.origin).pathname).toBe('/sign-in');
  });

  test('criterion 9: a viewer opens the list and a client page, and is sent home from /clients/new', async () => {
    const got = await create(w);
    const list = await page(w, '/clients', 'viewer');
    expect(list.status).toBe(200);
    expect(list.text).toContain(got.clients[0]!.name);
    const one = await page(w, `/clients/${got.id}`, 'viewer');
    expect(one.status).toBe(200);
    expect(one.text).toContain(got.clients[0]!.name);
    const form = await page(w, '/clients/new', 'viewer');
    expect(form.status).toBeGreaterThanOrEqual(300);
    expect(form.status).toBeLessThan(400);
    expect(new URL(form.location, w.origin).pathname).toBe('/');
  });
});

describe('criterion 8: the database fails', () => {
  test.each(['client_briefs', 'client_assets'])('criterion 8: when the %s insert fails nothing is saved, and sending again works', async (table) => {
    await sql(w.stack.owner, `create function public.p003_fail() returns trigger language plpgsql as $$ begin raise exception 'broken'; end $$;
      grant execute on function public.p003_fail() to public;
      create trigger p003_fail before insert on ${table} for each row execute function public.p003_fail()`);
    const body = submission({ pastPosts: ['one'] });
    try {
      const reply = await refused(body, 503);
      expect(reply.json.message).toMatch(/may not have (been )?saved/i);
      expect(reply.text).not.toMatch(/broken|prisma|postgres/i);
    } finally {
      await sql(w.stack.owner, 'drop function public.p003_fail() cascade');
    }
    await create(w, body);
  });

  test('criterion 8: when the database hangs the reply is 503 within 10 seconds, and sending again is safe', async () => {
    const body = submission({ pastPosts: ['one'] });
    // Holds a lock that blocks the last insert, so the transaction is halfway when it stops.
    const holder = spawn('psql', [w.stack.owner, '-Xq', '-c', 'begin; lock table client_assets in exclusive mode; select pg_sleep(30)'], { stdio: 'ignore' });
    try {
      await sleep(1_000);
      const reply = await post(w, body);
      expect(reply.status, reply.text).toBe(503);
      expect(reply.ms).toBeLessThan(10_000);
      expect(reply.json.message).toMatch(/may not have (been )?saved/i);
    } finally {
      holder.kill('SIGKILL');
      await sql(w.stack.owner, `select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and query like '%pg_sleep%' and pid <> pg_backend_pid()`);
    }
    await sleep(2_000);
    const again = await post(w, body);
    expect([200, 201], again.text).toContain(again.status);
    const got = await saved(w, body.submissionId);
    expect([got.clients.length, got.briefs.length, got.assets.length]).toEqual([1, 1, 1]);
  }, 60_000);
});

describe('criterion 13: no content in logs, no outside calls', () => {
  test('criterion 13: submitting does not call the website', async () => {
    const hits: string[] = [];
    const site = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.end('ok');
    });
    let connections = 0;
    site.on('connection', () => (connections += 1));
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
    try {
      const body = submission();
      body.brief = fullBrief();
      body.brief.business.website = `http://127.0.0.1:${(site.address() as AddressInfo).port}/SENTINELsite`;
      await create(w, body);
      await page(w, `/clients/${body.submissionId}`);
      await sleep(1_000);
      expect({ connections, hits }).toEqual({ connections: 0, hits: [] });
    } finally {
      site.close();
    }
  });

  test('criterion 13: logs hold no submitted content, whether saved, refused or failed', async () => {
    const body = minimal({ name: 'SENTINELlogname', pastPosts: ['SENTINELlogpost'] });
    body.brief.business.website = 'https://SENTINELlogsite.example';
    body.brief.brand = { voice: 'SENTINELlogvoice' };
    await create(w, body);
    await post(w, body);
    await refused({ ...body, submissionId: randomUUID(), timezone: 'SENTINELlogzone' });
    await refused('{"name":"SENTINELlogbroken', 400);
    await sql(w.stack.owner, `create function public.p003_fail() returns trigger language plpgsql as $$ begin raise exception 'broken %', new.data; end $$;
      grant execute on function public.p003_fail() to public;
      create trigger p003_fail before insert on client_briefs for each row execute function public.p003_fail()`);
    try {
      await refused({ ...body, submissionId: randomUUID() }, 503);
    } finally {
      await sql(w.stack.owner, 'drop function public.p003_fail() cascade');
    }
    await sleep(500);
    expect(w.app.proc.output()).not.toMatch(/SENTINELlog/i);
  });
});
