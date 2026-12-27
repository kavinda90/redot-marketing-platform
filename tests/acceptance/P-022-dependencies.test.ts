// P-022: the dependency review, the overrides and the lockfile. Reads files and never contacts the npm registry.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { ROOT, cleanEnv, copyRepo, createDb, dropDb, run } from './P-001-helpers';

interface LockPackage {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}
type Overrides = { [key: string]: string | Overrides };
interface Manifest {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  overrides?: Overrides;
}

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const manifest = () => JSON.parse(read('package.json')) as Manifest;
const lock = () => (JSON.parse(read('package-lock.json')) as { packages: Record<string, LockPackage> }).packages;

const nameOf = (path: string, entry: LockPackage) => entry.name ?? path.split('node_modules/').pop()!;
const copiesOf = (name: string) =>
  Object.entries(lock()).filter(([path, entry]) => path !== '' && nameOf(path, entry) === name);

/** Where Node would find `name` when it is required from the package at `from`. */
function resolve(packages: Record<string, LockPackage>, from: string, name: string): string | undefined {
  let base = from;
  for (;;) {
    const candidate = `${base ? `${base}/` : ''}node_modules/${name}`;
    if (packages[candidate]) return candidate;
    if (!base) return undefined;
    const cut = base.lastIndexOf('/node_modules/');
    base = cut < 0 ? '' : base.slice(0, cut);
  }
}

/** Names reached from `dependencies`, through dependencies, optional dependencies and required peers. */
function runtimePackages(): Set<string> {
  const packages = lock();
  const seen = new Set<string>();
  const names = new Set<string>();
  const queue: [string, string][] = Object.keys(packages['']!.dependencies ?? {}).map((name) => ['', name]);
  while (queue.length) {
    const [from, name] = queue.pop()!;
    const path = resolve(packages, from, name);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const entry = packages[path]!;
    names.add(nameOf(path, entry));
    const peers = Object.keys(entry.peerDependencies ?? {}).filter((p) => !entry.peerDependenciesMeta?.[p]?.optional);
    for (const next of [...Object.keys({ ...entry.dependencies, ...entry.optionalDependencies }), ...peers]) {
      queue.push([path, next]);
    }
  }
  return names;
}

// ---------------------------------------------------------------- the review
const REVIEW = 'docs/dependency-review.md';
const COLUMNS = ['Package', 'Advisory', 'Severity', 'Before', 'Fixed in', 'Runtime', 'Outcome', 'Reason'] as const;
type Row = Record<(typeof COLUMNS)[number], string>;

const plain = (cell: string) => cell.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '').trim();
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim());

/** The one table with the required columns, and everything in the document outside it. */
function review(): { rows: Row[]; prose: string } {
  expect(existsSync(join(ROOT, REVIEW)), `${REVIEW} is missing`).toBe(true);
  const lines = read(REVIEW).split('\n');
  const headers = lines.flatMap((line, i) =>
    line.trim().startsWith('|') && cells(line).map(plain).join('|') === COLUMNS.join('|') ? [i] : [],
  );
  expect(headers, `exactly one table with the columns ${COLUMNS.join(', ')}`).toHaveLength(1);
  const start = headers[0]!;
  let end = start + 2; // header and separator
  const rows: Row[] = [];
  for (; end < lines.length && lines[end]!.trim().startsWith('|'); end += 1) {
    const values = cells(lines[end]!);
    expect(values, `wrong number of cells: ${lines[end]}`).toHaveLength(COLUMNS.length);
    // Advisory keeps its markup, so that an ID inside a link address still counts.
    rows.push(Object.fromEntries(COLUMNS.map((c, i) => [c, c === 'Advisory' ? values[i]! : plain(values[i]!)])) as Row);
  }
  return { rows, prose: [...lines.slice(0, start), ...lines.slice(end)].join('\n') };
}

const label = (row: Row) => `${row.Package} ${row.Advisory}`;

function version(text: string): { numbers: number[]; pre: string } {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(text);
  expect(match, `"${text}" is not an exact version`).not.toBeNull();
  return { numbers: match!.slice(1, 4).map(Number), pre: match![4] ?? '' };
}

/** Negative when a is older than b. */
function compare(a: string, b: string): number {
  const x = version(a);
  const y = version(b);
  for (let i = 0; i < 3; i += 1) if (x.numbers[i] !== y.numbers[i]) return x.numbers[i]! - y.numbers[i]!;
  if (x.pre === y.pre) return 0;
  if (!x.pre || !y.pre) return x.pre ? -1 : 1;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true });
}

// What `npm audit` reported on 2026-12-25, before any change: each advisory with the top of its vulnerable range.
const ids = (list: string) => list.trim().split(/\s+/);
const AUDIT: [name: string, upper: string, advisories: string[]][] = [
  ['@hono/node-server', '<1.19.10', ids('wc8c-qw6v-h7f6')],
  ['@hono/node-server', '<1.19.13', ids('92pp-h63x-v22m')],
  ['@hono/node-server', '<1.19.15', ids('frvp-7c67-39w9')],
  ['@hono/node-server', '<1.19.18', ids('jpvv-r467-5p4w')],
  ['deepmerge-ts', '<8.0.0', ids('ggr8-5vv4-36mx')],
  ['effect', '<3.20.0', ids('38f7-945m-qr2g')],
  ['effect', '<=3.22.0', ids('7589-6fvf-x4pw')],
  ['hono', '<4.11.7', ids('9r54-q6cx-xmh5 6wqw-2p9w-4vw4 r354-f388-2fhh w332-q679-j88p')],
  ['hono', '<4.11.10', ids('gq3j-xvxp-8hrf')],
  ['hono', '<4.12.4', ids('5pq2-9x2x-5p6w p6xx-57qc-3wxr q5qw-h33p-qvwr')],
  ['hono', '<4.12.7', ids('v8w9-8mx6-g223')],
  ['hono', '<=4.12.11', ids('xf4j-xp2r-rqqx')],
  ['hono', '<4.12.12', ids('r5rp-j6wh-rvv4 wmmm-f939-6g9c xpcf-pg52-r92g 26pp-8wgv-hjvm')],
  ['hono', '<4.12.14', ids('458j-xx4x-4375')],
  ['hono', '<4.12.16', ids('9vqf-7f2p-gf9v 69xw-7hcm-h432')],
  ['hono', '<4.12.18', ids('qp7p-654g-cw7p hm8q-7f3q-5f36 p77w-8qqv-26rm')],
  ['hono', '<4.12.21', ids('xrhx-7g5j-rcj5 3hrh-pfw6-9m5x f577-qrjj-4474 2gcr-mfcq-wcc3')],
  ['hono', '<4.12.25', ids('rv63-4mwf-qqc2 wgpf-jwqj-8h8p 88fw-hqm2-52qc wwfh-h76j-fc44 j6c9-x7qj-28xf')],
  ['hono', '<4.12.27', ids('xgm2-5f3f-mvvc w62v-xxxg-mg59')],
  ['hono', '<4.12.34', ids('8j4g-w8fx-2239 f23p-vx2j-j53r 79qm-7rj5-m7r9')],
  ['hono', '<4.13.5', ids('gqvv-2mrq-wpjv g6gw-c38x-mqfc crvj-82cr-hjcx')],
  ['hono', '<4.13.7', ids('hxh3-vqpv-xpqv')],
  ['hono', '<=4.13.15', ids('h7mg-cq63-vhpq 4h7h-rv7c-7m2v 3gg2-335m-rxc6')],
  ['hono', '<4.13.16', ids('4m76-xfj5-7975 46wx-v44x-9hh2')],
  ['hono', '<4.13.26', ids('fchq-xxfc-3c5m')],
  ['lodash', '<=4.17.22', ids('xxjr-mmjv-4gpg')],
  ['lodash', '<=4.17.23', ids('r5fr-rjxr-66jc')],
  ['mysql2', '<3.22.0', ids('3f6p-5ww8-9rcr')],
  ['mysql2', '<=3.23.0', ids('rgwj-5xj2-c3m3')],
  ['mysql2', '<=3.24.6', ids('f763-mv98-7rv9')],
  ['valibot', '<=1.4.1', ids('5qjj-4xww-7phc')],
];

const rowsFor = (rows: Row[], name: string, id: string) =>
  rows.filter((row) => row.Package === name && row.Advisory.toLowerCase().includes(`ghsa-${id}`));

describe('criterion 1: the review document', () => {
  test('criterion 1: has the audit date and the totals by severity before and after', () => {
    const { prose } = review();
    expect(prose).toMatch(/\b20\d\d-\d\d-\d\d\b/);
    for (const word of [/\bbefore\b/i, /\bafter\b/i, /\bhigh\b/i, /\bmoderate\b/i]) expect(prose).toMatch(word);
    // The totals of the first audit.
    expect(prose).toMatch(/\b13\b/);
  });

  test('criterion 1: the table has complete rows, including mysql2, valibot and lodash', () => {
    const { rows } = review();
    for (const name of ['mysql2', 'valibot', 'lodash']) expect(rows.map((row) => row.Package)).toContain(name);
    for (const row of rows) {
      for (const column of ['Package', 'Advisory', 'Before'] as const) expect(row[column], `${label(row)}: ${column}`).not.toBe('');
      expect(row.Severity.toLowerCase(), label(row)).toMatch(/^(info|low|moderate|high|critical)$/);
    }
  });

  test('criterion 1: every advisory of the first audit has one row (scope: every finding)', () => {
    const { rows } = review();
    const wrong = AUDIT.flatMap(([name, , advisories]) =>
      advisories.filter((id) => rowsFor(rows, name, id).length !== 1).map((id) => `${name} GHSA-${id}`),
    );
    expect(wrong, 'advisories without exactly one row').toEqual([]);
  });
});

test('criterion 2: Runtime is yes or no and matches the lockfile', () => {
  const runtime = runtimePackages();
  const { rows } = review();
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(copiesOf(row.Package).length + (row.Outcome === 'fixed' ? 1 : 0), `${row.Package} is not in the lockfile`).toBeGreaterThan(0);
    expect(row.Runtime, label(row)).toBe(runtime.has(row.Package) ? 'yes' : 'no');
  }
});

describe('criterion 3: fixed findings', () => {
  test('criterion 3: Outcome is fixed or accepted, and every copy of a fixed package is at or above Fixed in', () => {
    const { rows } = review();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.Outcome, label(row)).toMatch(/^(fixed|accepted)$/);
      if (row.Outcome !== 'fixed') continue;
      version(row['Fixed in']);
      for (const [path, entry] of copiesOf(row.Package)) {
        expect(compare(entry.version!, row['Fixed in']), `${path} is ${entry.version}, below ${row['Fixed in']}`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test('criterion 3: Fixed in of a fixed row is outside the vulnerable range of its advisory', () => {
    const { rows } = review();
    for (const [name, upper, advisories] of AUDIT) {
      const inclusive = upper.startsWith('<=');
      const bound = upper.slice(inclusive ? 2 : 1);
      for (const row of advisories.flatMap((id) => rowsFor(rows, name, id))) {
        if (row.Outcome !== 'fixed') continue;
        expect(compare(row['Fixed in'], bound), `${label(row)}: vulnerable ${upper}`).toBeGreaterThanOrEqual(inclusive ? 1 : 0);
      }
    }
  });
});

test('criterion 4: only packages that are not runtime packages are accepted, each with a reason', () => {
  const runtime = runtimePackages();
  const { rows } = review();
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows.filter((r) => r.Outcome === 'accepted')) {
    expect(row.Runtime, label(row)).toBe('no');
    expect(runtime.has(row.Package), `${row.Package} is a runtime package`).toBe(false);
    expect(row.Reason.replace(/^[-–—]+$|^n\/a$/i, ''), `${label(row)}: Reason`).not.toBe('');
  }
});

test('criterion 5: prisma, mysql2, valibot, chevrotain and lodash are not runtime packages', () => {
  const runtime = runtimePackages();
  // Guards the walk itself: an empty result would pass the check below.
  for (const name of ['next', 'pg', 'pg-boss', '@prisma/client', '@prisma/adapter-pg']) expect(runtime).toContain(name);
  for (const name of ['prisma', 'mysql2', 'valibot', 'chevrotain', 'lodash']) expect(runtime).not.toContain(name);
});

test('criterion 6 (P-023 criterion 1): Prisma is one exact version from 7.10.1 to below 8, and no new direct package names appear', () => {
  const { dependencies, devDependencies } = manifest();
  const prisma = devDependencies.prisma!;
  expect(prisma).toMatch(/^7\.\d+\.\d+$/);
  expect(compare(prisma, '7.10.1'), `prisma ${prisma} is below 7.10.1`).toBeGreaterThanOrEqual(0);
  expect(dependencies['@prisma/client']).toBe(prisma);
  expect(dependencies['@prisma/adapter-pg']).toBe(prisma);
  for (const name of ['prisma', '@prisma/client', '@prisma/adapter-pg']) {
    expect(copiesOf(name).map(([, entry]) => entry.version), name).toEqual([prisma]);
  }
  const allowed = {
    dependencies: ['@prisma/adapter-pg', '@prisma/client', 'ajv', 'ajv-formats', 'next', 'openid-client', 'pg-boss', 'react', 'react-dom', 'tsx'],
    devDependencies: ['@types/node', '@types/react', '@types/react-dom', 'eslint', 'eslint-config-next', 'prisma', 'typescript', 'vitest'],
  };
  expect(Object.keys(dependencies).filter((name) => !allowed.dependencies.includes(name))).toEqual([]);
  expect(Object.keys(devDependencies).filter((name) => !allowed.devDependencies.includes(name))).toEqual([]);
});

test('criterion 7: every override is an exact version and the lockfile resolves to it', () => {
  const packages = lock();
  const nameIn = (key: string) => key.replace(/(?!^)@.*$/, '');
  // `within` holds the lockfile paths of the enclosing override's package, for nested overrides.
  function check(overrides: Overrides, within?: { name: string; paths: string[] }) {
    for (const [key, value] of Object.entries(overrides)) {
      const name = key === '.' ? within!.name : nameIn(key);
      let paths: string[];
      if (key === '.') paths = within!.paths;
      else if (!within) paths = copiesOf(name).map(([path]) => path);
      else paths = within.paths.flatMap((from) => resolve(packages, from, name) ?? []);
      if (typeof value !== 'string') {
        check(value, { name, paths });
        continue;
      }
      expect(value, `override for ${key}`).toMatch(/^\d+\.\d+\.\d+(-[\w.-]+)?$/);
      expect(paths.length, `override for ${key} matches nothing in the lockfile`).toBeGreaterThan(0);
      const versions = paths.map((path) => packages[path]!.version);
      // A key such as "name@<2" covers only some of the copies.
      if (key !== '.' && name !== key) expect(versions, key).toContain(value);
      else expect(new Set(versions), key).toEqual(new Set([value]));
    }
  }
  check(manifest().overrides ?? {});
});

describe('criterion 8: the lockfile and Prisma still work', () => {
  const cleanups: (() => unknown)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  }, 60_000);

  test('criterion 8: npm ci accepts the lockfile', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'p022-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(ROOT, file), join(dir, file));
    // Dry and offline: checks that the two files agree without installing or reaching the registry.
    const result = await run('npm', ['ci', '--dry-run', '--offline', '--ignore-scripts', '--cache', join(dir, 'cache')], cleanEnv(), dir);
    expect(result.code, result.output).toBe(0);
  }, 90_000);

  test('criterion 8: prisma generate works without DATABASE_URL', async () => {
    const copy = copyRepo();
    cleanups.push(copy.remove);
    const client = join(copy.dir, 'src', 'generated', 'prisma');
    rmSync(client, { recursive: true, force: true });
    const result = await run('node_modules/.bin/prisma', ['generate'], cleanEnv(), copy.dir);
    expect(result.code, result.output).toBe(0);
    expect(existsSync(join(client, 'client.ts')), result.output).toBe(true);
  }, 150_000);

  test('criterion 8: prisma db pull on a freshly migrated database leaves the schema unchanged', async () => {
    const db = await createDb('p022');
    cleanups.push(() => dropDb(db.name));
    const migrated = await run('sh', ['db/migrate.sh'], cleanEnv({ DATABASE_URL: db.url }));
    expect(migrated.code, migrated.output).toBe(0);
    const copy = copyRepo();
    cleanups.push(copy.remove);
    const pulled = await run('node_modules/.bin/prisma', ['db', 'pull'], cleanEnv({ DATABASE_URL: db.url }), copy.dir);
    expect(pulled.code, pulled.output).toBe(0);
    expect(readFileSync(join(copy.dir, 'prisma', 'schema.prisma'), 'utf8')).toBe(read('prisma/schema.prisma'));
  }, 150_000);
});
