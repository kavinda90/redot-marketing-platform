// P-040, tried after the build: the same save sent again when another website reading finished in between.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { closeWorld, minimal, world, type World } from './P-003-helpers';
import { addRun, answersOf, client, send, suggest, versions } from './P-040-helpers';

let w: World;
beforeAll(async () => {
  w = await world('p040break');
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

test.each([
  // A reading started after the save asks only about open questions, so it has nothing on the industry.
  ['no longer suggests the saved answer', { 'business.industry': suggest('Bakery') }, {}],
  ['suggests something else', { 'business.industry': suggest('Bakery') }, { 'business.industry': suggest('Cafe') }],
  ['first suggests the saved answer', {}, { 'business.industry': suggest('Bakery') }],
])('criterion 9: the same save again, after a new reading that %s, gets 200', async (_what, before, after) => {
  const { id, data } = await client(w, { brief: minimal().brief });
  await addRun(w, id, before);
  const brief = answersOf(data);
  brief.business.industry = 'Bakery';
  const body = { version: 1, brief };
  expect((await send(w, id, body)).status).toBe(201);

  // The reply is lost; a reading finishes; the browser sends the same bytes again.
  await addRun(w, id, after);
  const again = await send(w, id, body);
  expect(again.status, again.text).toBe(200);
  expect(again.json).toEqual({ version: 2, alreadySaved: true });
  expect(await versions(w, id)).toHaveLength(2);
}, 60_000);
