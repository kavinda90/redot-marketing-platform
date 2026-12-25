// Criteria 1, 3 and 8: running setup again after the logins are gone, and a database name that collides with a role.
import { expect, test } from 'vitest';
import { PARTS, SERVER_URL, sql } from './P-001-helpers';
import { partUrls, sandbox, setupStack } from './P-002-helpers';

// As after a rebuilt Postgres server or container: the env file survives, the roles setup made do not.
test('criterion 1: setup run again recreates logins that are gone, so the URLs in the env file work', async () => {
  const stack = await setupStack('lost');
  try {
    await sql(SERVER_URL, `drop database ${stack.dev} with (force)`);
    await sql(SERVER_URL, `drop role ${PARTS.map((part) => `${stack.dev}_${part}`).join(', ')}`);

    const again = await stack.setup();
    expect(again.code, again.output).toBe(0);
    const urls = partUrls(stack.values());
    for (const part of PARTS) expect(await sql(urls[part], 'select current_user'), part).toBe(`rmp_${part}`);
  } finally {
    await stack.drop();
  }
}, 120_000);

// With --dev-db rmp the login names are the shared role names. Setup must not touch those.
test('criterion 8: a dev database named rmp does not turn the shared roles into logins', async () => {
  // Never touch a real database of that name.
  expect(await sql(SERVER_URL, "select count(*) from pg_database where datname = 'rmp'")).toBe('0');
  const box = sandbox('clash', 'rmp');
  const shared = PARTS.map((part) => `'rmp_${part}'`).join(', ');
  try {
    await box.setup();
    expect(await sql(SERVER_URL, `select count(*) from pg_roles where rolname in (${shared}) and rolcanlogin`)).toBe('0');
  } finally {
    // Not box.drop(): that would drop the roles named after the database, which here are the shared ones.
    for (const part of PARTS) await sql(SERVER_URL, `alter role rmp_${part} nologin password null`).catch(() => {});
    await sql(SERVER_URL, 'drop database if exists rmp with (force)');
    await sql(SERVER_URL, `drop database if exists ${box.spare} with (force)`);
  }
}, 120_000);
