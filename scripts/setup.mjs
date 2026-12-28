// Creates the dev and test databases, migrates the dev one, makes one login per part of the app and
// writes their URLs to the env file. Safe to run again.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { PARTS, VALID_NAME, connect, loginNameProblem } from './logins.mjs';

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
if (!names.every((name) => VALID_NAME.test(name))) fail('Database names may only use a-z, 0-9 and _.');
const problem = loginNameProblem(values['dev-db'], 'dev database');
if (problem) fail(problem);

const postgres = connect(server, 'Is it running, and may this user create databases?');
function orFail(work) {
  try {
    return work();
  } catch (error) {
    fail(error.message);
  }
}
const query = (sql) => orFail(() => postgres.query(sql));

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

// Logins are named after the dev database, because Postgres roles are shared by the whole server.
// A login whose URL is already in the env file is left alone, password included, unless it is gone
// (a rebuilt server): then it is made again with the password in that URL.
for (const part of PARTS) {
  const variable = `${part.toUpperCase()}_DATABASE_URL`;
  const login = `${values['dev-db']}_${part}`;
  if (set[variable]) {
    const saved = URL.parse(set[variable]);
    if (saved?.username === login && saved.password && !orFail(() => postgres.roleExists(login))) {
      orFail(() => postgres.makeLogin(part, login, decodeURIComponent(saved.password)));
    }
    continue;
  }
  const password = randomBytes(24).toString('hex');
  orFail(() => postgres.makeLogin(part, login, password));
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
