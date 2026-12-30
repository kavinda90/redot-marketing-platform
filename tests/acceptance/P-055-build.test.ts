// P-055 criteria 5 to 8: the app is built once per Vitest run. The real buildApp() runs, with a stand-in for `npm run build`.
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ROOT, put, sleep } from './P-001-helpers';
import { PRELUDE, RUN_ID, project } from './P-055-helpers';

const FILES = 6;
let made: ReturnType<typeof project> | undefined;
afterEach(() => made?.remove());

/** Takes a while, records its start and end, and fails when a file named `fail` is there. */
const BUILD = `import { appendFileSync, existsSync } from 'node:fs';
const log = (at) => appendFileSync('builds', JSON.stringify({ at, pid: process.pid }) + '\\n');
log('start');
await new Promise((r) => setTimeout(r, 3000));
if (existsSync('fail')) {
  console.log('PLANTED-BUILD-FAILURE');
  process.exit(1);
}
log('end');
`;

const asks = (file: number) => `${PRELUDE}
import { buildApp } from './health-page';
test('asks for the built app', async () => {
  log({ file: ${file}, at: 'asked', pid: process.pid, runId: process.env.${RUN_ID} });
  try {
    await buildApp();
  } catch (error) {
    log({ file: ${file}, at: 'failed', message: String(error.message) });
    throw error;
  }
  const finished = (() => { try { return readFileSync('builds', 'utf8').includes('"end"'); } catch { return false; } })();
  log({ file: ${file}, at: 'continued', finished });
}, 420000);
`;

function madeUp() {
  const files: Record<string, string> = { 'build.mjs': BUILD };
  for (let i = 0; i < FILES; i += 1) files[`tests/acceptance/B-00${i}.test.ts`] = asks(i);
  for (const helper of ['health-page.ts', 'P-001-helpers.ts']) files[`tests/acceptance/${helper}`] = readFileSync(join(ROOT, 'tests/acceptance', helper), 'utf8');
  return (made = project(files));
}

interface Entry {
  file: number;
  at: 'asked' | 'failed' | 'continued';
  pid?: number;
  runId?: string;
  message?: string;
  finished?: boolean;
}
interface Build {
  at: 'start' | 'end';
  pid: number;
}

const builds = (of: ReturnType<typeof project>) => of.log<Build>('builds').filter((entry) => entry.at === 'start').length;

test('criterion 5: files asking at once, in separate processes, cause one build and none continues before it ends', async () => {
  const run = madeUp();
  const result = await run.vitest();
  expect(result.code, result.output).toBe(0);
  const entries = run.log<Entry>();
  expect(new Set(entries.filter((e) => e.at === 'asked').map((e) => e.pid)).size).toBe(FILES);
  expect(builds(run)).toBe(1);
  const continued = entries.filter((e) => e.at === 'continued');
  expect(continued).toHaveLength(FILES);
  expect(continued.every((e) => e.finished)).toBe(true);
}, 150_000);

test('criterion 6: when the build fails, every file that asked fails with its output, after one build', async () => {
  const run = madeUp();
  put(run.dir, 'fail', '');
  const began = Date.now();
  const result = await run.vitest();
  expect(result.code, result.output).not.toBe(0);
  expect(Date.now() - began).toBeLessThan(90_000);
  const failed = run.log<Entry>().filter((e) => e.at === 'failed');
  expect(failed, result.output).toHaveLength(FILES);
  for (const entry of failed) expect(entry.message).toContain('PLANTED-BUILD-FAILURE');
  expect(builds(run)).toBe(1);
}, 150_000);

test('criterion 6: a failed build is not covered up by the successful build of an earlier run', async () => {
  const run = madeUp();
  const first = await run.vitest();
  expect(first.code, first.output).toBe(0);
  rmSync(join(run.dir, 'log'));
  put(run.dir, 'fail', '');
  const second = await run.vitest();
  expect(second.code, second.output).not.toBe(0);
  const entries = run.log<Entry>();
  expect(entries.filter((e) => e.at === 'continued')).toEqual([]);
  expect(entries.filter((e) => e.at === 'failed')).toHaveLength(FILES);
}, 200_000);

test('criterion 7: when the process doing the build is killed, no waiting file hangs', async () => {
  const run = madeUp();
  const running = run.vitest(['run'], {}, 400_000);
  const end = Date.now() + 60_000;
  while (builds(run) === 0 && Date.now() < end) await sleep(50);
  expect(builds(run), 'no build started').toBeGreaterThan(0);
  const build = run.log<Build>('builds')[0]!.pid;

  // The builder is the test process above the stand-in build: build <- sh <- npm <- test process.
  const workers = new Set(run.log<Entry>().map((e) => e.pid));
  const { execFileSync } = await import('node:child_process');
  const parent = (pid: number) => Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' }).trim());
  const group = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(build)], { encoding: 'utf8' }).trim());
  let builder = build;
  for (let i = 0; i < 6 && !workers.has(builder); i += 1) builder = parent(builder);
  expect(workers.has(builder), 'the building test process was not found').toBe(true);
  process.kill(builder, 'SIGKILL');
  process.kill(-group, 'SIGKILL');
  const killedAt = Date.now();

  const result = await running;
  expect(Date.now() - killedAt, result.output).toBeLessThan(400_000);
  expect(result.code, result.output).not.toBe(0);
  const entries = run.log<Entry>();
  const killed = entries.find((e) => e.pid === builder)!.file;
  for (let file = 0; file < FILES; file += 1) {
    if (file === killed) continue;
    const outcome = entries.find((e) => e.file === file && e.at !== 'asked');
    expect(outcome, `file ${file} neither failed nor continued:\n${result.output}`).toBeDefined();
    if (outcome!.at === 'continued') expect(outcome!.finished).toBe(true);
    else expect(outcome!.message).toMatch(/build.*(died|killed|stopped|gone|did not finish)/is);
  }
}, 420_000);

test('criterion 8: a second run builds again, even when started with the first run’s ID in its environment', async () => {
  const run = madeUp();
  const first = await run.vitest();
  expect(first.code, first.output).toBe(0);
  const [firstId, ...rest] = [...new Set(run.log<Entry>().filter((e) => e.at === 'asked').map((e) => e.runId))];
  expect(firstId, `the config gave the workers no ${RUN_ID}`).toBeTruthy();
  expect(rest, 'the files of one run got different run IDs').toEqual([]);
  expect(builds(run)).toBe(1);

  rmSync(join(run.dir, 'log'));
  const second = await run.vitest(['run'], { [RUN_ID]: firstId! });
  expect(second.code, second.output).toBe(0);
  expect(builds(run)).toBe(2);
  expect(run.log<Entry>().map((e) => e.runId)).not.toContain(firstId);
}, 200_000);
