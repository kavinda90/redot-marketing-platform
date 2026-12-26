// Creates the dev and test databases, migrates the dev one, makes one login per part of the app and
// writes their URLs to the env file. Safe to run again.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';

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
// Longer names would be cut short by Postgres once a login suffix is added.
if (values['dev-db'].length > 54) fail('The dev database name may be at most 54 characters.');
// Its logins would have the names of the shared roles (rmp_web and so on), which must never log in.
if (values['dev-db'] === 'rmp') fail('The dev database may not be named rmp. Choose another name.');

// SQL goes through stdin, so passwords never show in the process list.
// Never prints the URL or psql's output, which may hold a password.
function query(sql) {
  const result = spawnSync('psql', [server.href, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    input: sql,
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
const exists = existsSync(envFile);
const current = exists ? readFileSync(envFile, 'utf8') : '';
const set = parseEnv(current);
const added = set.DATABASE_URL ? [] : [`DATABASE_URL=${dev.href}`];

const roleExists = (role) => query(`select 1 from pg_roles where rolname = '${role}'`) !== '';

function makeLogin(part, login, password) {
  if (!roleExists(login)) query(`create role "${login}" login`);
  query(`
    alter role "${login}" login password '${password.replaceAll("'", "''")}';
    grant rmp_${part} to "${login}";
    alter role "${login}" set role rmp_${part};
  `);
}

// Logins are named after the dev database, because Postgres roles are shared by the whole server.
// A login whose URL is already in the env file is left alone, password included, unless it is gone
// (a rebuilt server): then it is made again with the password in that URL.
for (const part of ['web', 'agent', 'executor', 'queue']) {
  const variable = `${part.toUpperCase()}_DATABASE_URL`;
  const login = `${values['dev-db']}_${part}`;
  if (set[variable]) {
    const saved = URL.parse(set[variable]);
    if (saved?.username === login && saved.password && !roleExists(login)) {
      makeLogin(part, login, decodeURIComponent(saved.password));
    }
    continue;
  }
  const password = randomBytes(24).toString('hex');
  makeLogin(part, login, password);
  const url = new URL(dev);
  url.hostname ||= 'localhost'; // a URL without a host cannot carry a user
  url.searchParams.delete('user'); // these would override the login
  url.searchParams.delete('password');
  url.username = login;
  url.password = password;
  added.push(`${variable}=${url.href}`);
}

if (added.length) {
  const lines = `${added.join('\n')}\n`;
  if (exists) appendFileSync(envFile, current && !current.endsWith('\n') ? `\n${lines}` : lines);
  else writeFileSync(envFile, lines, { flag: 'wx', mode: 0o600 });
}
// It holds passwords, so only its owner may read it.
chmodSync(envFile, 0o600);
console.log(!exists ? 'Wrote the env file.' : added.length ? 'Added to the env file.' : 'Kept the existing env file.');
