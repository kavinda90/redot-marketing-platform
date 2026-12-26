// Which missing logins a rerun of scripts/setup.mjs makes again, from URLs edited by hand.
// Not shared with the acceptance helpers, for the same reason as worker-shutdown.test.ts.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const server = new URL(process.env.DATABASE_URL || 'postgres://localhost/postgres');
server.pathname = '/postgres';
const sql = (query: string, url = server.href) =>
  execFileSync('psql', [url, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', query], { encoding: 'utf8' }).trim();

test('a missing login is made again only when its URL names it, whatever characters the password has', () => {
  const dev = `rmp_byhand_test_${randomBytes(4).toString('hex')}`;
  const spare = `${dev}_spare`;
  const dir = mkdtempSync(join(tmpdir(), 'setup-'));
  const envFile = join(dir, 'env');
  const web = new URL(server);
  web.pathname = `/${dev}`;
  web.username = `${dev}_web`;
  web.password = encodeURIComponent("it's @ secret");
  const agent = new URL(web);
  agent.username = `${dev}_byhand`;
  writeFileSync(envFile, `WEB_DATABASE_URL=${web.href}\nAGENT_DATABASE_URL="${agent.href}"\n`);
  try {
    const args = ['--', 'scripts/setup.mjs', '--server', server.href, '--dev-db', dev, '--test-db', spare];
    execFileSync('node', [...args, '--env-file', envFile], { stdio: 'pipe' });
    expect(sql('select current_user', web.href)).toBe('rmp_web');
    expect(sql(`select count(*) from pg_roles where rolname in ('${dev}_agent', '${dev}_byhand')`)).toBe('0');
  } finally {
    sql(`drop database if exists ${dev} with (force)`);
    sql(`drop database if exists ${spare} with (force)`);
    sql(`drop role if exists ${['web', 'agent', 'executor', 'queue'].map((part) => `${dev}_${part}`).join(', ')}`);
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
