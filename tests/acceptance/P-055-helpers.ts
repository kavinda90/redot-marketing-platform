// Shared by the P-055 tests: a small made-up project that runs under a copy of the real vitest.config.ts.
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, cleanEnv, put, run } from './P-001-helpers';

export const ALONE = ['P-002-owner', 'P-002-recovery', 'P-024-local-only', 'P-033-dev-log'];

/** The environment variable in which vitest.config.ts gives every worker the run's ID. */
export const RUN_ID = 'VITEST_RMP_RUN_ID';

export function project(files: Record<string, string>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'p055-')));
  cpSync(join(ROOT, 'vitest.config.ts'), join(dir, 'vitest.config.ts'));
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
  // Its own temporary folder, so that its build lock cannot meet the one of the run around it.
  put(dir, 'tmp/.keep', '');
  put(dir, 'package.json', JSON.stringify({ type: 'module', scripts: { build: 'node build.mjs' } }));
  for (const [path, body] of Object.entries(files)) put(dir, path, body);
  const env = (extra: Record<string, string> = {}) => cleanEnv({ TMPDIR: join(dir, 'tmp'), NO_COLOR: '1', FORCE_COLOR: '0', ...extra });
  return {
    dir,
    vitest: (args: string[] = ['run'], extra: Record<string, string> = {}, ms = 120_000) =>
      run(join(dir, 'node_modules/.bin/vitest'), args, env(extra), dir, ms),
    /** The lines the made-up files logged, in the order they were written. */
    log<T = Record<string, unknown>>(name = 'log'): T[] {
      const path = join(dir, name);
      if (!existsSync(path)) return [];
      return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as T);
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** The first lines of every made-up test file: `log({...})` appends one line to the project's log. */
export const PRELUDE = `import { appendFileSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
const log = (entry, name = 'log') => appendFileSync(name, JSON.stringify(entry) + '\\n');
const entries = () => { try { return readFileSync('log', 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
`;
