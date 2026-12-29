// P-007, after the build: cases the first tests did not cover.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { page } from './P-003-helpers';
import { plan, seed } from './P-006-helpers';
import {
  closeEnvironment, environment, generate, objection, objections, planPath, type Env,
} from './P-007-helpers';

let env: Env;
beforeAll(async () => {
  env = await environment('p007brk');
}, 500_000);
afterAll(async () => {
  await closeEnvironment(env);
}, 60_000);

describe('criterion 16: the rewrite changes nothing', () => {
  test('criterion 16: the objections are still shown when the lead strategist sends the draft back unchanged', async () => {
    const same = () => plan({ summary: 'The lead strategist kept this.' });
    const p = await generate(env, await seed(env.db), {
      lead: [same(), same()],
      critic: [objections(objection('SENTINELignored'))],
    });
    const got = await page(env.w, planPath(p), 'approver');
    expect(got.status).toBe(200);
    expect(got.text).toContain('SENTINELignored');
    expect(got.text).not.toMatch(/raised no objections|could not be read/i);
  });
});
