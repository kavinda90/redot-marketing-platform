// P-055 break tests: in watch mode one Vitest process does several runs, and each must test a fresh build.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ROOT, cleanEnv, kill, put, start, until } from './P-001-helpers';
import { PRELUDE, project } from './P-055-helpers';

const BUILD = "import { appendFileSync } from 'node:fs';\nappendFileSync('builds', 'built\\n');\n";

const FILE = `${PRELUDE}
import { buildApp } from './health-page';
test('asks for the built app', async () => {
  await buildApp();
  log({ at: 'continued' });
}, 60000);
`;

test('criterion 8: a rerun in watch mode builds again and does not reuse the earlier result', async () => {
  const files: Record<string, string> = { 'build.mjs': BUILD, 'tests/acceptance/W-000.test.ts': FILE };
  for (const helper of ['health-page.ts', 'P-001-helpers.ts']) files[`tests/acceptance/${helper}`] = readFileSync(join(ROOT, 'tests/acceptance', helper), 'utf8');
  const made = project(files);
  const lines = (name: string) => made.log<unknown>(name).length;
  const builds = () => readFileSync(join(made.dir, 'builds'), 'utf8').split('\n').filter(Boolean).length;
  const watching = start(
    join(made.dir, 'node_modules/.bin/vitest'),
    ['--watch'],
    cleanEnv({ TMPDIR: join(made.dir, 'tmp'), NO_COLOR: '1', FORCE_COLOR: '0' }),
    made.dir,
  );
  try {
    await until('the first run', 30_000, () => lines('log') === 1 && watching.output().includes('Waiting for file changes'));
    expect(builds()).toBe(1);
    // As after a change to the app: a test file is saved and Vitest runs it again.
    put(made.dir, 'tests/acceptance/W-000.test.ts', `${FILE}// saved again\n`);
    await until('the rerun', 30_000, () => lines('log') === 2);
    expect(builds(), `the rerun used the first run's build:\n${watching.output()}`).toBe(2);
  } finally {
    await kill(watching);
    made.remove();
  }
}, 90_000);
