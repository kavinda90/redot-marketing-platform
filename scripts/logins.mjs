// The restricted database logins, shared by setup.mjs (this computer) and prepare-database.mjs (a
// server). Node built-ins and psql only. Errors carry messages that are safe to print.
import { spawnSync } from 'node:child_process';

export const PARTS = ['web', 'agent', 'executor', 'queue'];

export const VALID_NAME = /^[a-z_][a-z0-9_]*$/;

/** Why logins cannot be named after this database, or undefined when they can. */
export function loginNameProblem(database, label) {
  if (!VALID_NAME.test(database)) return 'Database names may only use a-z, 0-9 and _.';
  // Longer names would be cut short by Postgres once a login suffix is added.
  if (database.length > 54) return `The ${label} name may be at most 54 characters.`;
  // Its logins would have the names of the shared roles (rmp_web and so on), which must never log in.
  if (database === 'rmp') return `The ${label} may not be named rmp. Choose another name.`;
}

/** psql against one server. `hint` ends the message when a query fails. */
export function connect(server, hint) {
  // SQL goes through stdin, so login passwords never show in the process list.
  // Never passes on the URL or psql's output, which may hold a password.
  function query(sql) {
    const result = spawnSync('psql', [server.href, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
      input: sql,
      encoding: 'utf8',
      env: { PGCONNECT_TIMEOUT: '10', ...process.env },
    });
    if (result.error) throw new Error('Could not run psql. Install the PostgreSQL client tools and try again.');
    if (result.status !== 0) {
      throw new Error(`Could not connect to or use Postgres at ${server.host || 'the local socket'}. ${hint}`);
    }
    return result.stdout.trim();
  }

  const roleExists = (role) => query(`select 1 from pg_roles where rolname = '${role}'`) !== '';

  function makeLogin(part, login, password) {
    if (!roleExists(login)) query(`create role "${login}" login`);
    query(`
      alter role "${login}" login password '${password.replaceAll("'", "''")}';
      grant rmp_${part} to "${login}";
      alter role "${login}" set role rmp_${part};
    `);
  }

  return { query, roleExists, makeLogin };
}
