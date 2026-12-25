// Criterion 6: the worker refuses a missing or wrong login, and runs with the right ones.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { PARTS, cleanEnv, killAll, sleep, sql, start, urlVariable } from './P-001-helpers';
import { beat, heartbeats, password, setupStack, switched, worker, type Stack } from './P-002-helpers';

let stack: Stack;

beforeAll(async () => {
  stack = await setupStack('logins');
}, 90_000);

afterEach(async () => {
  await killAll();
});

afterAll(async () => {
  await stack?.drop();
});

async function expectRefused(variable: string, value: string) {
  const proc = start('npm', ['run', '--silent', 'worker'], cleanEnv({ ...stack.env, [variable]: value }));
  const code = await Promise.race([proc.exited, sleep(15_000).then(() => 'still running')]);
  const output = proc.output();
  expect(code, output).not.toBe('still running');
  expect(code, output).not.toBe(0);
  expect(output).toContain(variable);
  expect(output).not.toMatch(/postgres(ql)?:\/\//);
  for (const url of [...Object.values(stack.urls), value].filter(Boolean)) {
    // Short passwords, such as a local "postgres", are ordinary words; the generated ones are not.
    if (password(url).length >= 12) expect(output).not.toContain(password(url));
  }
  expect(await heartbeats(stack.owner), 'no job may run').toBe(0);
}

describe.each(['queue', 'agent', 'executor'] as const)('criterion 6: the %s URL', (part) => {
  const variable = urlVariable(part);

  test(`criterion 6: exits non-zero and names ${variable} when it is missing`, async () => {
    await expectRefused(variable, '');
  }, 30_000);

  test.each(PARTS.filter((other) => other !== part))(`criterion 6: refuses the %s login as ${variable}`, async (other) => {
    await expectRefused(variable, stack.urls[other]);
  }, 30_000);

  test(`criterion 6: refuses the database owner as ${variable}, even switched to the right role`, async () => {
    await expectRefused(variable, stack.owner);
    const url = switched(stack.owner, `rmp_${part}`);
    expect(await sql(url, 'select current_user')).toBe(`rmp_${part}`);
    await expectRefused(variable, url);
  }, 60_000);
});

test('criterion 6: with correct URLs, two workers started at once complete a heartbeat within 15 seconds', async () => {
  const both = [worker(stack.env), worker(stack.env)];
  await beat(stack.owner, 0, 15_000, both);
  await sleep(5_000);
  for (const proc of both) expect(proc.child.exitCode, proc.output()).toBeNull();
}, 60_000);
