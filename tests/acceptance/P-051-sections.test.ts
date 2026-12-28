// P-051 criteria 4 to 7: one list of the brief's sections, and every answer has one.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ROOT } from './P-001-helpers';

const TITLES = ['Business', 'Goal', 'Audience', 'Offers', 'Budget', 'Brand', 'Channels', 'Measurement and rules', 'Capacity'];
const shared = () => import('../../src/app/clients/sections');

test('criterion 4: each section title is written in one place in src/', () => {
  const files = (readdirSync(join(ROOT, 'src'), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  for (const title of TITLES) {
    const found = files.flatMap((file) => {
      const text = readFileSync(join(ROOT, 'src', file), 'utf8');
      return [...text.matchAll(new RegExp(`(['"\`])${title}\\1`, 'g'))].map(() => file);
    });
    expect(found, title).toHaveLength(1);
  }
});

test('criterion 4: the shared list has the same nine titles in the same order', async () => {
  const { sections } = await shared();
  expect(sections().map(([title]) => title)).toEqual(TITLES);
});

interface Node {
  properties?: Record<string, Node>;
  items?: Node;
}
const schema = JSON.parse(readFileSync(join(ROOT, 'schemas/client-brief.schema.json'), 'utf8')) as Required<Node>;

/** The path of every answer the schema allows. */
const paths = (node: Node, path: string): string[] => {
  if (node.properties) return Object.entries(node.properties).flatMap(([key, child]) => paths(child, `${path}.${key}`));
  if (node.items?.properties) return paths(node.items, `${path}.0`);
  return [path];
};

test('criterion 5: every answer of every top-level property of the schema except sources has a section', async () => {
  const { sectionOf } = await shared();
  const without = Object.entries(schema.properties)
    .filter(([key]) => key !== 'sources')
    .flatMap(([key, node]) => paths(node, key))
    .filter((path) => !TITLES.includes(sectionOf(path)!));
  expect(without).toEqual([]);
});

/** Runs the builder's unit test on a copy of the code whose schema has been changed by `edit`. */
function unitTest(edit: (s: Required<Node>) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'p051-'));
  try {
    for (const part of ['src', 'schemas', 'tests/unit/brief-sections.test.ts', 'package.json', 'tsconfig.json', 'vitest.config.ts']) {
      cpSync(join(ROOT, part), join(dir, part), { recursive: true });
    }
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    const changed = structuredClone(schema);
    edit(changed);
    writeFileSync(join(dir, 'schemas/client-brief.schema.json'), JSON.stringify(changed));
    const run = spawnSync(join(dir, 'node_modules/.bin/vitest'), ['run', 'tests/unit/brief-sections.test.ts'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    });
    return { status: run.status, output: run.stdout + run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('criterion 5: the unit test passes as things are, and fails naming a property that has no section', () => {
  const now = unitTest(() => {});
  expect(now.status, now.output).toBe(0);
  const added = unitTest((s) => {
    s.properties.zebracrossing = { properties: { stripes: {} } };
  });
  expect(added.status, added.output).not.toBe(0);
  expect(added.output).toContain('zebracrossing');
}, 150_000);

describe('criterion 6: each answer belongs to its section', () => {
  test('criterion 6: every question of sections(3, 5) belongs to the section that lists it', async () => {
    const { sections, sectionOf } = await shared();
    const shown = sections(3, 5);
    expect(shown.map(([title]) => title)).toEqual(TITLES);
    const questions = shown.flatMap(([title, fields]) => fields.map(([path]) => [path, title] as const));
    expect(questions.map(([path]) => path)).toEqual(expect.arrayContaining(['audience.2.who', 'offers.4.name']));
    for (const [path, title] of questions) expect(sectionOf(path), path).toBe(title);
  });

  test.each([
    ['measurement.notes', 'Measurement and rules'],
    ['rules.banned_claims', 'Measurement and rules'],
    ['business.competitors', 'Business'],
    ['business.website', 'Business'],
    ['budget.currency', 'Budget'],
    ['audience.1.objections', 'Audience'],
    ['audience.49.questions_they_ask', 'Audience'],
    ['offers.49.name', 'Offers'],
    ['brand.examples_they_like', 'Brand'],
    ['capacity.client_can_supply', 'Capacity'],
  ])('criterion 6: %s gives %s', async (path, title) => {
    const { sectionOf } = await shared();
    expect(sectionOf(path)).toBe(title);
  });
});

test.each([
  'sources', 'sources.business.website', 'unknown', 'unknown.business', '', '.', '.business', 'Business',
  'businesses.industry', '__proto__', 'constructor', 'toString', 'x'.repeat(100_000),
])('criterion 7: bad input %#, gives no section and does not throw', async (path) => {
  const { sectionOf } = await shared();
  expect(sectionOf(path)).toBeUndefined();
});
