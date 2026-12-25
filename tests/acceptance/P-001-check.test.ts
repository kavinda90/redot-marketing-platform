// Criteria 8 and 9: the real scripts, run in a copy of the checkout that sits inside a .factory/ folder.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { cleanEnv, copyRepo, createDb, dropDb, put, run } from './P-001-helpers';

let copy: ReturnType<typeof copyRepo>;
let db: Awaited<ReturnType<typeof createDb>>;
const planted: string[] = [];

function standIn(name: string, passes: boolean) {
  return `import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
test('${name}', () => { writeFileSync('ran-${name}', ''); assert.ok(${passes}); });
`;
}

beforeAll(async () => {
  db = await createDb('check');
  copy = copyRepo();
  // In the copy only: stand-ins that record that they ran. The real tests of the board are not under test here.
  for (const name of ['guard', 'factory']) put(copy.dir, `tests/${name}.test.mjs`, standIn(name, true));
}, 60_000);

afterEach(() => {
  for (const path of planted.splice(0)) rmSync(join(copy.dir, path), { recursive: true, force: true });
});

afterAll(async () => {
  copy?.remove();
  if (db) await dropDb(db.name);
});

function plant(path: string, body: string) {
  put(copy.dir, path, body);
  planted.push(path);
}

const script = (name: string) => run('npm', ['run', name], cleanEnv({ DATABASE_URL: db.url }), copy.dir, 200_000);

const SYNTAX_ERROR = 'export const broken: = ;\n';
const TYPE_ERROR = "export const wrong: number = 'not a number';\n";
const LINT_WARNING = 'const unused: any = 1;\nexport default { a: 1 };\n';
const FAILING_TEST = "import { expect, test } from 'vitest';\n\ntest('planted failure', () => {\n  expect(1).toBe(2);\n});\n";

describe('criterion 8: npm run check', () => {
  test('criterion 8: passes when every part passes, having run the guard, factory and database tests', async () => {
    const result = await script('check');
    expect(result.code, result.output).toBe(0);
    expect(existsSync(join(copy.dir, 'ran-guard'))).toBe(true);
    expect(existsSync(join(copy.dir, 'ran-factory'))).toBe(true);
    expect(result.output).toContain('Database safety tests passed.');
  }, 240_000);

  test.each(['guard', 'factory'])('criterion 8: fails when the %s tests fail', async (name) => {
    put(copy.dir, `tests/${name}.test.mjs`, standIn(name, false));
    try {
      expect((await script('check')).code).not.toBe(0);
    } finally {
      put(copy.dir, `tests/${name}.test.mjs`, standIn(name, true));
    }
  }, 240_000);

  test.each([
    ['type check', 'src/planted.ts', TYPE_ERROR],
    ['lint', 'src/planted.ts', 'export default { a: 1 };\n'],
    ['Vitest', 'tests/unit/planted.test.ts', FAILING_TEST],
  ])('criterion 8: fails when the %s fails', async (_part, path, body) => {
    plant(path, body);
    const result = await script('check');
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain('planted');
  }, 240_000);

  test('criterion 8: fails when the database tests fail', async () => {
    const path = 'db/tests/safety.sql';
    const original = readFileSync(join(copy.dir, path), 'utf8');
    put(copy.dir, path, "do $$ begin raise exception 'planted'; end $$;\n");
    try {
      const result = await script('check');
      expect(result.code, result.output).not.toBe(0);
      expect(result.output).toContain('planted');
    } finally {
      put(copy.dir, path, original);
    }
  }, 240_000);
});

describe('criterion 9: .factory/ is ignored, src/ and tests/unit/ are not', () => {
  test('criterion 9: broken files and failing tests under .factory/ affect none of the three', async () => {
    for (const root of ['.factory/work/OTHER/src', '.factory/work/OTHER/tests/unit', '.factory/work/OTHER/tests/acceptance']) {
      plant(`${root}/syntax.ts`, SYNTAX_ERROR);
      plant(`${root}/types.ts`, TYPE_ERROR);
      plant(`${root}/lint.ts`, LINT_WARNING);
      plant(`${root}/planted.test.ts`, FAILING_TEST);
    }
    for (const name of ['typecheck', 'lint', 'test']) {
      const result = await script(name);
      expect(result.code, `npm run ${name}:\n${result.output}`).toBe(0);
    }
  }, 240_000);

  test.each(['src', 'tests/unit'])('criterion 9: broken files in %s/ fail the type check and lint', async (root) => {
    for (const [name, file, body] of [
      ['typecheck', 'syntax.ts', SYNTAX_ERROR],
      ['typecheck', 'types.ts', TYPE_ERROR],
      ['lint', 'syntax.ts', SYNTAX_ERROR],
      ['lint', 'lint.ts', LINT_WARNING],
    ] as const) {
      const path = `${root}/planted-${file}`;
      plant(path, body);
      const result = await script(name);
      expect(result.code, `npm run ${name} with ${path}:\n${result.output}`).not.toBe(0);
      expect(result.output).toContain(`planted-${file}`);
      rmSync(join(copy.dir, path));
    }
  }, 240_000);

  test('criterion 9: a failing test in tests/unit/ fails Vitest', async () => {
    plant('tests/unit/planted.test.ts', FAILING_TEST);
    const result = await script('test');
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toContain('planted failure');
  }, 120_000);

  test('criterion 9: Vitest fails when it finds no tests', async () => {
    // Catches an ignore rule that matches the whole checkout.
    rmSync(join(copy.dir, 'tests/unit'), { recursive: true, force: true });
    const result = await script('test');
    expect(result.code, result.output).not.toBe(0);
    expect(result.output).toMatch(/no test files found/i);
  }, 120_000);
});
