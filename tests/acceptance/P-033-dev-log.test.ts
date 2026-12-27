// P-033 criterion 7, under `npm run dev`, which START-HERE.md says to run: its request log must not show the callback's code.
import { expect, test } from 'vitest';
import { cleanEnv, freePort, kill, sleep, start, until } from './P-001-helpers';

test('criterion 7: the dev server logs no code or state from the sign-in callback', async () => {
  // In the checkout itself: a copy links node_modules from outside, which Turbopack will not compile a route with.
  const port = await freePort();
  const dev = start('npm', ['run', 'dev', '--', '-p', String(port)], cleanEnv());
  try {
    await until('the dev server to be ready', 30_000, () => {
      if (dev.child.exitCode !== null) throw new Error(`npm run dev exited:\n${dev.output()}`);
      return dev.output().includes('Ready in');
    });
    const reply = await fetch(`http://127.0.0.1:${port}/auth/callback?code=SENTINELcode&state=SENTINELstate`, {
      redirect: 'manual',
    });
    expect(reply.status, 'the callback route answered').toBe(303);
    await sleep(2_000);
    expect(dev.output()).not.toContain('SENTINEL');
  } finally {
    await kill(dev);
  }
}, 60_000);
