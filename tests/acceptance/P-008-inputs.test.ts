// P-008 criteria 9 and 10: what the agents are given.
/* eslint-disable @typescript-eslint/no-explicit-any -- inputs have no fixed shape here */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  asset, brief, database, day, item, model, post, saved, seed, strings, write,
  type Db, type Fake,
} from './P-008-helpers';

let db: Db;
beforeAll(async () => {
  db = await database('p008i');
}, 120_000);
afterAll(async () => {
  await db?.drop();
}, 60_000);

/** Everything any call was told. */
const told = (fake: Fake) => fake.calls.map((c) => `${c.system}\n${c.text}`).join('\n');
/** A first draft that fails a check, so that there is a rewrite to inspect too. */
const withRewrite = () => model({ writer: [post({ text: 'It cures anything' }), post()] });

describe('criterion 9: the inputs', () => {
  test('criterion 9: the writer gets the brief, plan, slot and assets', async () => {
    const calendar = [item('facebook', day(5), { idea: 'IDEA-ZERO' }), item('facebook', day(8), { idea: 'IDEA-ONE' })];
    const ids = await seed(db, { calendar });
    await asset(db, ids, 'TITLE-A', 'BODY-A', 0, 'KIND-A');
    const fake = model();
    expect(await write(db, ids, fake, { slot: 1 })).toEqual({ status: 'done' });
    const { input } = fake.calls[0]!;
    expect(input.brief.business.what_they_sell).toBe('Sourdough bread');
    expect(input.plan.calendar).toHaveLength(2);
    expect(input.slot).toEqual(calendar[1]);
    expect(input.assets).toEqual([{ kind: 'KIND-A', title: 'TITLE-A', body: 'BODY-A' }]);
  });

  test('criterion 9: the brief is the campaign’s, even when a newer one is confirmed', async () => {
    const ids = await seed(db, { brief: brief({ brand: { voice: 'VOICE-OF-CAMPAIGN' } }) });
    await db.owner.client_briefs.create({
      data: {
        client_id: ids.clientId,
        version: 2,
        data: brief({ brand: { voice: 'VOICE-NEWER' } }),
        confirmed_by: db.approver,
        confirmed_at: new Date(),
      },
    });
    const fake = withRewrite();
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect(fake.calls[0]!.input.brief.brand.voice).toBe('VOICE-OF-CAMPAIGN');
    expect(told(fake)).not.toContain('VOICE-NEWER');
  });

  test('criterion 9: no call holds another client’s data', async () => {
    const other = await seed(db, {
      brief: brief({ brand: { voice: 'OTHER-BRIEF' } }),
      calendar: [item('facebook', day(5), { idea: 'OTHER-PLAN' })],
    });
    await asset(db, other, 'OTHER-TITLE', 'OTHER-BODY');
    const ids = await seed(db);
    await asset(db, ids, 'Mine', 'My own post');
    const fake = withRewrite();
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect(fake.calls).toHaveLength(3);
    expect(told(fake)).not.toContain('OTHER-');
  });

  test('criterion 9: the assets are the newest 20 that have a body', async () => {
    const ids = await seed(db);
    // ASSET-0 is the newest.
    for (let n = 0; n < 25; n++) await asset(db, ids, `ASSET-${n}`, `body ${n}`, n + 1);
    await asset(db, ids, 'NO-BODY', null, 0, 'photo');
    const fake = model();
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    const titles = fake.calls[0]!.input.assets.map((a: any) => a.title);
    expect(titles.sort()).toEqual(Array.from({ length: 20 }, (_, n) => `ASSET-${n}`).sort());
  });

  test('criterion 9: huge assets are limited to 30,000 characters in all', async () => {
    const ids = await seed(db);
    for (let n = 0; n < 6; n++) await asset(db, ids, `BIG-${n}`, 'x'.repeat(12_000), n);
    await asset(db, ids, 'VAST', 'y'.repeat(200_000), 100);
    const fake = model();
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    const { assets } = fake.calls[0]!.input;
    expect(assets.map((a: any) => a.title)).toContain('BIG-0');
    expect(strings(assets).join('').length).toBeLessThanOrEqual(30_000);
  });

  test('criterion 9: email addresses become [email] in every call', async () => {
    const ids = await seed(db, {
      brief: brief({ brand: { voice: 'Warm, like jo@brief.test' } }),
      calendar: [item('facebook', day(5), { idea: 'Ask sam@plan.test' })],
      planOver: { summary: 'Plan by lee@summary.test' },
    });
    await asset(db, ids, 'From kim@title.test', 'Write to ann@body.test');
    const fake = model({
      writer: [post({ text: 'Write to max@draft.test' }), post()],
      critic: [{ problems: [{ problem: 'Names pat@critic.test', brief_section: 'brand' }] }],
    });
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect(fake.calls).toHaveLength(3);
    expect(told(fake)).not.toMatch(/@(brief|plan|summary|title|body|draft|critic)\.test/);
    expect(fake.calls[0]!.text).toContain('[email]');
    expect(await saved(db, ids)).toBeDefined();
  });
});

describe('criterion 10: expired offers', () => {
  const offers = [
    { name: 'OFFER-EXPIRED', details: 'Was $99', valid_until: day(9) },
    { name: 'OFFER-LAST-DAY', details: 'Ends that day', valid_until: day(10) },
    { name: 'OFFER-LATER', details: 'Still on', valid_until: day(40) },
    { name: 'OFFER-OPEN', details: 'No end', valid_until: null },
    { name: 'OFFER-PLAIN', details: 'No date' },
  ];

  test('criterion 10: an offer that ends before the slot’s date is left out of every call', async () => {
    const ids = await seed(db, { brief: brief({ offers }), calendar: [item('facebook', day(10))] });
    const fake = withRewrite();
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect(fake.calls[0]!.input.brief.offers.map((o: any) => o.name)).toEqual(offers.slice(1).map((o) => o.name));
    expect(told(fake)).not.toContain('OFFER-EXPIRED');
  });

  test('criterion 10: the price of an expired offer is not known text', async () => {
    const ids = await seed(db, { brief: brief({ offers }), calendar: [item('facebook', day(10))] });
    expect(await write(db, ids, model({ writer: [post({ text: 'Only $99' })] }))).toEqual({ status: 'done' });
    expect((await saved(db, ids)).results.problems.join('\n')).toContain('99');
  });

  test('criterion 10: a brief whose offers have all expired is still written', async () => {
    const ids = await seed(db, { brief: brief({ offers: [offers[0]] }), calendar: [item('facebook', day(10))] });
    const fake = model();
    expect(await write(db, ids, fake)).toEqual({ status: 'done' });
    expect(fake.calls[0]!.input.brief.offers).toEqual([]);
  });
});
