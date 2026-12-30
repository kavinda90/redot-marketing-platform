// P-055 criteria 1 to 4 and 10: which files Vitest runs, in what order, and how many at once.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ROOT, cleanEnv, put, run } from './P-001-helpers';
import { ALONE, PRELUDE, project } from './P-055-helpers';

const testFiles = (root: string) =>
  ['tests/acceptance', 'tests/unit']
    .flatMap((folder) => (readdirSync(join(root, folder), { recursive: true }) as string[]).map((file) => join(folder, file)))
    .filter((file) => file.endsWith('.test.ts'))
    .sort();

interface Listed {
  file: string;
  projectName?: string;
}

/** What `vitest list` says it would run, without running it. */
function listed(output: string, root: string): (Listed & { path: string })[] {
  const json = JSON.parse(output.slice(output.search(/^\[/m))) as Listed[];
  return json.map((entry) => ({ ...entry, path: relative(realpathSync(root), realpathSync(entry.file)) }));
}

const list = () => run(join(ROOT, 'node_modules/.bin/vitest'), ['list', '--filesOnly', '--json'], cleanEnv({ NO_COLOR: '1' }), ROOT, 60_000);

test('criterion 1: every test file of this checkout is found exactly once', async () => {
  const result = await list();
  expect(result.code, result.output).toBe(0);
  expect(listed(result.output, ROOT).map((entry) => entry.path).sort()).toEqual(testFiles(ROOT));
}, 90_000);

test('criterion 1: a new file is found without being listed anywhere', async () => {
  const empty = "import { test } from 'vitest';\ntest('ok', () => {});\n";
  const made = project(
    Object.fromEntries(
      [...ALONE.map((name) => `tests/acceptance/${name}`), 'tests/acceptance/Z-999-new', 'tests/acceptance/deep/er/new', 'tests/unit/brand-new', 'tests/unit/deep/new'].map(
        (name) => [`${name}.test.ts`, empty],
      ),
    ),
  );
  try {
    put(made.dir, 'tests/other/not-one.test.ts', empty);
    put(made.dir, '.factory/work/X/tests/unit/not-one.test.ts', empty);
    const result = await made.vitest(['list', '--filesOnly', '--json']);
    expect(result.code, result.output).toBe(0);
    expect(listed(result.output, made.dir).map((entry) => entry.path).sort()).toEqual(testFiles(made.dir));
  } finally {
    made.remove();
  }
}, 90_000);

test('criterion 2: npm run check runs the same six parts in the same order', () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  expect(scripts.check).toBe(
    'npm run test:guard && npm run test:factory && npm run typecheck && npm run lint && npm run test:db && npm run test',
  );
  expect(scripts.test).toBe('vitest run');
});

test('criterion 3: every name in the alone list exists, and exactly those four are in the alone project', async () => {
  for (const name of ALONE) expect(existsSync(join(ROOT, `tests/acceptance/${name}.test.ts`)), name).toBe(true);
  const result = await list();
  expect(result.code, result.output).toBe(0);
  const files = listed(result.output, ROOT);
  const alone = files.filter((entry) => entry.projectName === 'alone').map((entry) => entry.path);
  expect(alone.sort()).toEqual(ALONE.map((name) => `tests/acceptance/${name}.test.ts`).sort());
  expect([...new Set(files.map((entry) => entry.projectName))].sort()).toEqual(['alone', 'together']);
}, 90_000);

interface Event {
  file: string;
  at: 'start' | 'end';
}

/** A made-up file. A file that is not alone waits until it has seen a second one running beside it. */
const recorded = (file: string, together: boolean) => `${PRELUDE}
test('recorded', async () => {
  log({ file: '${file}', at: 'start' });
  if (${together}) {
    const end = Date.now() + 15000;
    while (entries().filter((e) => e.at === 'start' && e.file.startsWith('t')).length < 2 && Date.now() < end) await sleep(50);
  }
  await sleep(${together ? 1500 : 500});
  log({ file: '${file}', at: 'end' });
}, 30000);
`;

/** Runs the four alone names and eight other files; returns what they logged. */
async function runMadeUp(processors?: number) {
  const files: Record<string, string> = {};
  for (const name of ALONE) files[`tests/acceptance/${name}.test.ts`] = recorded(name, false);
  for (let i = 0; i < 4; i += 1) {
    files[`tests/acceptance/A-00${i}.test.ts`] = recorded(`t-acceptance-${i}`, true);
    files[`tests/unit/u${i}.test.ts`] = recorded(`t-unit-${i}`, true);
  }
  const made = project(files);
  try {
    const extra: Record<string, string> = {};
    if (processors) {
      // A computer with another number of processors, as far as the config can tell.
      put(
        made.dir,
        'processors.cjs',
        `const os = require('node:os');
const real = os.cpus()[0];
os.availableParallelism = () => ${processors};
os.cpus = () => Array.from({ length: ${processors} }, () => real);
require('node:module').syncBuiltinESMExports();
`,
      );
      extra.NODE_OPTIONS = `--require ${join(made.dir, 'processors.cjs')}`;
    }
    const result = await made.vitest(['run'], extra);
    expect(result.code, result.output).toBe(0);
    const events = made.log<Event>();
    expect(events).toHaveLength(24);
    return events;
  } finally {
    made.remove();
  }
}

function mostAtOnce(events: Event[]) {
  let now = 0;
  let most = 0;
  for (const event of events) most = Math.max(most, (now += event.at === 'start' ? 1 : -1));
  return most;
}

const isAlone = (event: Event) => ALONE.includes(event.file);

describe('the order and the number of workers', () => {
  test('criterion 3: the alone files run one at a time, before any other file starts', async () => {
    const events = await runMadeUp();
    const first = events.slice(0, ALONE.length * 2);
    expect(first.every(isAlone), JSON.stringify(events)).toBe(true);
    expect(mostAtOnce(first)).toBe(1);
  }, 150_000);

  test('criterion 10: the file that creates the shared roles has finished before any file starts beside another', async () => {
    const events = await runMadeUp();
    const rolesMade = events.findIndex((event) => event.file === 'P-002-owner' && event.at === 'end');
    const firstOther = events.findIndex((event) => !isAlone(event));
    expect(rolesMade).toBeGreaterThanOrEqual(0);
    expect(rolesMade, JSON.stringify(events)).toBeLessThan(firstOther);
  }, 150_000);

  test.each([
    ['as many processors as this computer has', undefined],
    ['2 processors', 2],
    ['64 processors', 64],
  ])('criterion 4: with %s, other files run side by side with 2 to 4 workers', async (_what, processors) => {
    const others = (await runMadeUp(processors)).filter((event) => !isAlone(event));
    const most = mostAtOnce(others);
    expect(most, JSON.stringify(others)).toBeGreaterThanOrEqual(2);
    expect(most, JSON.stringify(others)).toBeLessThanOrEqual(4);
  }, 150_000);
});
