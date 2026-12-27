// P-003 criteria 5 and 8, found by trying to break the build.
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql, sleep } from './P-001-helpers';
import { closeWorld, post, submission, totals, world, type World } from './P-003-helpers';

let w: World;
beforeAll(async () => {
  w = await world('break');
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

/** The request as text, with `channels` put in as the channels available. */
const withChannels = (channels: string) => {
  const body = submission();
  body.brief.channels.available = 'CHANNELS';
  return JSON.stringify(body).replace('"CHANNELS"', () => channels);
};

test('criterion 8: when the session check times out the reply is 503, not "signed out"', async () => {
  // Only the session tables hang; the database still answers other queries.
  const holder = spawn('psql', [w.stack.owner, '-Xq', '-c', 'begin; lock table sessions in access exclusive mode; select pg_sleep(30)'], { stdio: 'ignore' });
  try {
    await sleep(1_000);
    const reply = await post(w, submission());
    expect(reply.ms).toBeLessThan(10_000);
    expect(reply.status, reply.text).toBe(503);
  } finally {
    holder.kill('SIGKILL');
    await sql(w.stack.owner, `select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and query like '%pg_sleep%' and pid <> pg_backend_pid()`);
  }
}, 60_000);

test('criterion 5: an unknown field named __proto__ is refused like any other', async () => {
  const before = await totals(w);
  // Added as text: in an object literal this name sets the prototype and is not sent.
  const reply = await post(w, JSON.stringify(submission()).replace('{', '{"__proto__":"x",'));
  expect(reply.status, reply.text).toBe(400);
  expect(await totals(w)).toBe(before);
});

// The design's money limit (2,147,483,647 cents) applies to every amount, not only the budget.
test('criterion 5: a value per result over the money limit is refused', async () => {
  const body = submission();
  body.brief.goal.value_per_result_cents = 2_147_483_648;
  const before = await totals(w);
  const reply = await post(w, body);
  expect(reply.status, reply.text).toBe(400);
  expect(reply.json.fields).toHaveProperty(['brief.goal.value_per_result_cents']);
  expect(await totals(w)).toBe(before);
});

describe('criterion 5: hostile lists', () => {
  test('criterion 5: two deeply nested values in the channel list get 400', async () => {
    const deep = '['.repeat(100_000) + ']'.repeat(100_000);
    const before = await totals(w);
    const reply = await post(w, withChannels(`[${deep},${deep}]`));
    expect(reply.status, reply.text.slice(0, 300)).toBe(400);
    expect(await totals(w)).toBe(before);
  });

  // Last: it can leave the app busy for a long time.
  test('criterion 5: a very long channel list is refused quickly', async () => {
    const many = JSON.stringify(Array.from({ length: 60_000 }, (_, i) => ({ a: i })));
    const before = await totals(w);
    const reply = await post(w, withChannels(many));
    expect(reply.status, reply.text.slice(0, 300)).toBe(400);
    expect(reply.ms).toBeLessThan(10_000);
    expect(await totals(w)).toBe(before);
  }, 60_000);
});
