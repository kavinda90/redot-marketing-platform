// The restricted database logins, shared by setup.mjs (this computer) and prepare-database.mjs (a
// server). Node built-ins and psql only. Errors carry messages that are safe to print.
import { spawnSync } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';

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

/** The form Postgres stores a password in. Sent instead of the password, which it could log. */
function scramHash(password) {
  // Postgres normalises other characters before hashing, which Node cannot do.
  if (/[^\x00-\x7f]/.test(password)) throw new Error('Login passwords may only use ASCII characters.');
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, 4096, 32, 'sha256');
  const hmac = (text) => createHmac('sha256', salted).update(text).digest();
  const storedKey = createHash('sha256').update(hmac('Client Key')).digest('base64');
  const serverKey = hmac('Server Key').toString('base64');
  return `SCRAM-SHA-256$4096:${salt.toString('base64')}$${storedKey}:${serverKey}`;
}

/** psql against one server. `hint` ends the message when a query fails. */
export function connect(server, hint) {
  // SQL goes through stdin, so password hashes never show in the process list.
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
    const hash = scramHash(password); // first, so a refused password changes nothing
    if (!roleExists(login)) query(`create role "${login}" login`);
    query(`
      alter role "${login}" login password '${hash}';
      grant rmp_${part} to "${login}";
      alter role "${login}" set role rmp_${part};
    `);
  }

  return { query, roleExists, makeLogin };
}
