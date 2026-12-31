// P-008 criteria 1, 2, 4 and 5: the saved draft, the agents used, the one rewrite and what is recorded.
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { config } from '../../src/agents/config';
import { itemId, WRITING_AGENTS } from '../../src/agents/content';
import { ROOT } from './P-001-helpers';
import {
  blog, database, day, email, good, item, items, model, post, runs, saved, seed, strings, versions, write, WRITER_OF,
  type Db, type Written,
} from './P-008-helpers';

let db: Db;
beforeAll(async () => {
  db = await database('p008w');
}, 120_000);
afterAll(async () => {
  await db?.drop();
}, 60_000);

const CHANNELS: Written[] = ['facebook', 'instagram', 'blog', 'email'];

/** Every row of every table the writer may not write. */
async function otherTables() {
  const tables = await db.owner.$queryRaw<{ name: string }[]>`
    select tablename::text as name from pg_tables
    where schemaname = 'public' and tablename not in ('content_items', 'content_versions', 'agent_runs')
    order by 1`;
  const rows: Record<string, unknown> = {};
  for (const { name } of tables) {
    rows[name] = await db.owner.$queryRawUnsafe(`select to_jsonb(t)::text as row from "${name}" t order by 1`);
  }
  return rows;
}

describe('criterion 1: one saved draft', () => {
  test.each(CHANNELS)('criterion 1: a %s slot is saved as one item with version 1, on the rmp_agent role', async (channel) => {
    const ids = await seed(db, { calendar: [item(channel)] });
    const before = await otherTables();
    const fake = model();
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });

    const [row, ...more] = await items(db, ids);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ client_id: ids.clientId, campaign_id: ids.campaignId, channel, source: 'platform' });
    expect(row!.id).toBe(itemId(ids.planId, 0));
    const all = await versions(db, ids);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ content_item_id: row!.id, client_id: ids.clientId, version: 1 });
    expect(await otherTables()).toEqual(before);

    const calls = await runs(db, ids);
    expect(calls).toHaveLength(fake.calls.length);
    for (const call of calls) expect(call).toMatchObject({ campaign_id: ids.campaignId, status: 'done' });
  });

  // 09:00 on each side of a clock change, and in zones far from UTC.
  test.each([
    ['America/Toronto', '2027-03-13', '2027-03-13T14:00:00.000Z'],
    ['America/Toronto', '2027-03-14', '2027-03-14T13:00:00.000Z'],
    ['America/Toronto', '2027-11-07', '2027-11-07T14:00:00.000Z'],
    ['Pacific/Auckland', '2027-04-04', '2027-04-03T21:00:00.000Z'],
    ['Pacific/Kiritimati', '2027-05-01', '2027-04-30T19:00:00.000Z'],
    ['Asia/Kolkata', '2027-05-01', '2027-05-01T03:30:00.000Z'],
    ['UTC', '2027-05-01', '2027-05-01T09:00:00.000Z'],
  ])('criterion 1: planned_for in %s on %s is 09:00 there', async (timezone, date, expected) => {
    const ids = await seed(db, { timezone, calendar: [item('facebook', date)] });
    expect(await write(db, ids, model(), { now: new Date('2027-01-05T12:00:00Z') })).toEqual({ status: 'done' });
    expect((await items(db, ids))[0]!.planned_for!.toISOString()).toBe(expected);
  });

  test('criterion 1: each slot of a plan gets its own item, with that slot’s channel and date', async () => {
    const calendar = [item('facebook', day(5)), item('blog', day(9)), item('email', day(12))];
    const ids = await seed(db, { calendar });
    for (const slot of [2, 0]) expect(await write(db, ids, model(), { slot })).toEqual({ status: 'done' });
    const rows = await items(db, ids);
    expect(rows.map((r) => [r.id, r.channel]).sort()).toEqual(
      [[itemId(ids.planId, 0), 'facebook'], [itemId(ids.planId, 2), 'email']].sort(),
    );
  });

  test('criterion 1: itemId is a stable UUID that differs by plan and slot', async () => {
    const a = '11111111-1111-4111-8111-111111111111';
    const b = '22222222-2222-4222-8222-222222222222';
    expect(itemId(a, 0)).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(itemId(a, 0)).toBe(itemId(a, 0));
    expect(new Set([itemId(a, 0), itemId(a, 1), itemId(a, 11), itemId(b, 0), itemId(b, 1)]).size).toBe(5);
  });

  test.each(['planning', 'paused'] as const)('criterion 1: a %s campaign can still be written', async (campaign) => {
    const ids = await seed(db, { campaign });
    expect(await write(db, ids)).toEqual({ status: 'done' });
  });
});

describe('criterion 2: the writer for each channel, then the critic', () => {
  test('criterion 2: the four agents are configured with prompts', () => {
    expect([...WRITING_AGENTS].sort()).toEqual(['blog-writer', 'content-critic', 'email-writer', 'post-writer']);
    for (const agent of WRITING_AGENTS) {
      const writer = agent !== 'content-critic';
      expect(config.agents[agent]).toMatchObject({
        model: writer ? 'claude-sonnet-5-6' : 'claude-opus-5-6',
        maxOutputTokens: 16_000,
        timeoutMs: 180_000,
      });
      expect(existsSync(join(ROOT, 'src/agents/prompts', `${agent}.md`))).toBe(true);
    }
  });

  test.each(CHANNELS)('criterion 2: %s uses its writer, the critic gets the draft, the body matches the schema', async (channel) => {
    const writer = WRITER_OF[channel];
    const draft = good[writer]({ needs_from_client: ['A photo of the shop'] });
    const ids = await seed(db, { calendar: [item(channel)] });
    const fake = model({ writer: [draft] });
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });

    expect(fake.agents()).toEqual([writer, 'critic']);
    expect((await runs(db, ids)).map((r) => r.agent)).toEqual([`${writer}-writer`, 'content-critic']);
    const given = strings(fake.critics()[0]!.input);
    for (const text of strings(draft)) expect(given).toContain(text);

    const { body } = await saved(db, ids);
    expect(body).toEqual(draft);
    const ajv = new Ajv2020({ strict: false });
    addFormats.default(ajv);
    const schema = fake.calls[0]!.schema;
    expect(ajv.validate(schema, body), ajv.errorsText()).toBe(true);
    expect([...schema.required].sort()).toEqual(Object.keys(good[writer]()).sort());
  });
});

describe('criteria 4 and 5: one rewrite, then save', () => {
  const bad = () => post({ text: 'It Cures anything, at $99.' });
  const raised = [{ problem: 'CRITIC-SAYS the voice is too formal', brief_section: 'brand' }];

  test('criterion 4: with no problems there is one writer call', async () => {
    const ids = await seed(db);
    const fake = model();
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect(fake.agents()).toEqual(['post', 'critic']);
    expect((await saved(db, ids)).results).toEqual({ problems: [], critic: [] });
  });

  test('criterion 4: check problems alone cause one rewrite, told the draft and every problem', async () => {
    const ids = await seed(db);
    const fixed = post({ text: 'Fixed: fresh bread daily.' });
    const fake = model({ writer: [bad(), fixed] });
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect(fake.agents()).toEqual(['post', 'critic', 'post']);
    const told = strings(fake.writers()[1]!.input);
    expect(told).toContain(bad().text);
    expect(told.filter((s) => s !== bad().text).join('\n')).toContain('99');
    expect(told.filter((s) => s !== bad().text).join('\n').toLowerCase()).toContain('cures anything');
    expect((await saved(db, ids)).body).toEqual(fixed);
  });

  test('criterion 4: critic problems alone cause one rewrite, and the critic does not run again', async () => {
    const ids = await seed(db, { calendar: [item('blog')] });
    const fixed = blog({ title: 'A warmer title' });
    const fake = model({ writer: [blog(), fixed], critic: [{ problems: raised }] });
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect(fake.agents()).toEqual(['blog', 'critic', 'blog']);
    const told = strings(fake.writers()[1]!.input);
    expect(told.join('\n')).toContain('CRITIC-SAYS');
    expect(told).toContain(blog().body);
    const { body, results } = await saved(db, ids);
    expect(body).toEqual(fixed);
    expect(results).toEqual({ problems: [], critic: raised });
    expect(await runs(db, ids)).toHaveLength(3);
  });

  test('criterion 4: the checks run again on the rewrite', async () => {
    const ids = await seed(db, { calendar: [item('email')] });
    const fake = model({ writer: [email(), email({ subject: 'Now only $83' })], critic: [{ problems: raised }] });
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect((await saved(db, ids)).results.problems.join('\n')).toContain('83');
  });

  test('criterion 5: a draft that still fails is saved with what the checks find in it, not in the first', async () => {
    const ids = await seed(db);
    const second = post({ text: 'Still wrong: $47 off.' });
    const fake = model({ writer: [bad(), second], critic: [{ problems: raised }] });
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect(fake.agents()).toEqual(['post', 'critic', 'post']);
    const { body, results, version } = await saved(db, ids);
    expect(version).toBe(1);
    expect(body).toEqual(second);
    expect(results.critic).toEqual(raised);
    const problems = results.problems.join('\n');
    expect(problems).toContain('47');
    expect(problems).not.toContain('99');
    expect(problems.toLowerCase()).not.toContain('cures anything');
    expect(problems).not.toContain('CRITIC-SAYS');
  });
});
