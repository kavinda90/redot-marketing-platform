// Criteria 7 and 9: the database owner need not be a superuser, as on most hosted Postgres servers.
// P-001 asked only for a user that may create databases and roles.
import { randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { PARTS, SERVER_URL, cleanEnv, run, sql } from './P-001-helpers';
import { partUrls, sandbox } from './P-002-helpers';

test('criterion 9: setup migrates and makes the logins when the database owner is not a superuser', async () => {
  const owner = `rmp_plain_test_${randomBytes(4).toString('hex')}`;
  const secret = randomBytes(16).toString('hex');
  const server = new URL(SERVER_URL);
  server.hostname ||= 'localhost';
  server.username = owner;
  server.password = secret;
  const box = sandbox('plain');
  try {
    await sql(SERVER_URL, `create role ${owner} login createdb createrole password '${secret}'`);
    // The shared roles already exist here. This is what Postgres 16 gives the user who created them.
    for (const part of PARTS) {
      const exists = await sql(SERVER_URL, `select count(*) from pg_roles where rolname = 'rmp_${part}'`);
      if (exists === '0') await sql(SERVER_URL, `create role rmp_${part} nologin`);
      await sql(SERVER_URL, `grant rmp_${part} to ${owner} with admin true, inherit false, set false`);
    }

    const result = await run(
      'node',
      ['--', 'scripts/setup.mjs', '--server', server.href, '--dev-db', box.dev, '--test-db', box.spare, '--env-file', box.envFile],
      cleanEnv(),
    );
    expect(result.code, result.output).toBe(0);
    const urls = partUrls(box.values());
    for (const part of PARTS) expect(await sql(urls[part], 'select current_user'), part).toBe(`rmp_${part}`);
  } finally {
    // The databases and logins go first: the owner cannot be dropped while its grants to them remain.
    await box.drop();
    await sql(SERVER_URL, `drop role if exists ${owner}`);
  }
}, 120_000);
