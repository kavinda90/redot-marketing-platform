// Creates the dev and test databases, migrates the dev one and writes the env file. Safe to run again.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));

function fail(message) {
  console.error(message);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    server: { type: 'string', default: 'postgres://localhost/postgres' },
    'dev-db': { type: 'string', default: 'rmp_dev' },
    'test-db': { type: 'string', default: 'rmp_test' },
    'env-file': { type: 'string', default: resolve(root, '.env') },
  },
});

let server;
try {
  server = new URL(values.server);
} catch {
  fail('--server is not a valid postgres:// URL.');
}
const names = [values['dev-db'], values['test-db']];
if (!names.every((name) => /^[a-z_][a-z0-9_]*$/.test(name))) fail('Database names may only use a-z, 0-9 and _.');

// Never prints the URL, which may hold a password.
function query(sql) {
  const result = spawnSync('psql', [server.href, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    encoding: 'utf8',
    env: { PGCONNECT_TIMEOUT: '10', ...process.env },
  });
  if (result.error) fail('Could not run psql. Install the PostgreSQL client tools and try again.');
  if (result.status !== 0) {
    fail(`Could not connect to or use Postgres at ${server.host || 'the local socket'}. Is it running, and may this user create databases?`);
  }
  return result.stdout.trim();
}

for (const name of names) {
  if (query(`select 1 from pg_database where datname = '${name}'`)) continue;
  query(`create database "${name}"`);
  console.log(`Created database ${name}`);
}

const dev = new URL(server);
dev.pathname = `/${values['dev-db']}`;

const migrated = spawnSync('sh', [resolve(root, 'db/migrate.sh')], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: dev.href },
});
if (migrated.status !== 0) fail('Migrating the dev database failed. See the error above.');

const envFile = values['env-file'];
if (existsSync(envFile)) {
  console.log('Kept the existing env file.');
} else {
  writeFileSync(envFile, `DATABASE_URL=${dev.href}\n`, { flag: 'wx', mode: 0o600 });
  console.log('Wrote the env file.');
}
