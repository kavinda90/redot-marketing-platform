// Criterion 1 (running the app): the dev server must not write into the checkout.
// The board commits whatever is left there, including instructions that later agents would read.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { cleanEnv, copyRepo, freePort, kill, sleep, start, until } from './P-001-helpers';

test('criterion 1: npm run dev, run by a coding agent, writes no agent instructions into the checkout', async () => {
  const copy = copyRepo();
  const files = ['AGENTS.md', 'CLAUDE.md'].map((name) => join(copy.dir, name));
  rmSync(files[0]!, { force: true });
  const read = () => files.map((path) => (existsSync(path) ? readFileSync(path, 'utf8') : null));
  const before = read();
  // Next only writes these files when it sees that an agent started it.
  const env = cleanEnv({ AI_AGENT: 'claude-code', CLAUDECODE: '1' });
  const dev = start('npm', ['run', 'dev', '--', '-p', String(await freePort())], env, copy.dir);
  try {
    await until('the dev server to be ready', 30_000, () => {
      if (dev.child.exitCode !== null) throw new Error(`npm run dev exited:\n${dev.output()}`);
      return dev.output().includes('Ready in');
    });
    await sleep(5_000);
    expect(read(), dev.output()).toEqual(before);
  } finally {
    await kill(dev);
    copy.remove();
  }
}, 60_000);
