// Run before each deploy, as the database's owner: applies the migrations to DATABASE_URL, then makes
// or updates the four restricted logins. Safe to run again. Needs only Node, sh and psql.
// Never prints a password or a database URL.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PARTS, connect, loginNameProblem } from './logins.mjs';

function prepare() {
  const server = URL.parse(process.env.DATABASE_URL ?? '');
  // psql would read any other text as the name of a local database.
  if (!server || !['postgres:', 'postgresql:'].includes(server.protocol)) {
    throw new Error('DATABASE_URL must be set to a PostgreSQL connection URL.');
  }

  const passwords = new Map();
  for (const part of PARTS) {
    const variable = `${part.toUpperCase()}_DB_PASSWORD`;
    const password = process.env[variable] ?? '';
    if (!/^[A-Za-z0-9]{24,}$/.test(password)) {
      throw new Error(`${variable} must be at least 24 characters, letters and digits only.`);
    }
    const [other] = [...passwords].find(([, used]) => used.password === password) ?? [];
    if (other) throw new Error(`${other.toUpperCase()}_DB_PASSWORD and ${variable} must be different.`);
    passwords.set(part, { password });
  }

  const postgres = connect(server, 'Check that it is running and that DATABASE_URL is right.');
  const database = postgres.query('select current_database()');
  const problem = loginNameProblem(database, 'database');
  if (problem) throw new Error(problem);
  if (postgres.query('select rolsuper or rolcreaterole from pg_roles where rolname = current_user') !== 't') {
    throw new Error('The DATABASE_URL user may not create roles (it needs CREATEROLE). Nothing was changed.');
  }

  const migrated = spawnSync('sh', [fileURLToPath(new URL('../db/migrate.sh', import.meta.url))], {
    stdio: 'inherit',
    env: { PGCONNECT_TIMEOUT: '10', ...process.env, DATABASE_URL: server.href },
  });
  if (migrated.status !== 0) throw new Error('Migrating failed. See the error above. No login was changed.');

  for (const [part, { password }] of passwords) {
    postgres.makeLogin(part, `${database}_${part}`, password);
    console.log(`The ${part} login is ready.`);
  }
}

try {
  prepare();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
