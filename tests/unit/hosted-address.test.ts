// Database addresses that scripts/hosted.mjs refuses before it starts anything.
import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

test.each([
  ['DB_HOST', 'sentinel.invalid/elsewhere'],
  ['DB_HOST', 'someone@sentinel.invalid'],
  ['DB_PORT', 'sentinel'],
  ['DB_PORT', '99999'],
])('hosted refuses %s=%s without printing it', (name, value) => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: '',
    WEB_DATABASE_URL: '',
    DB_HOST: '127.0.0.1',
    DB_PORT: '5432',
    DB_NAME: 'staging',
    WEB_DB_PASSWORD: 'x'.repeat(24),
    [name]: value,
  };
  const result = spawnSync(process.execPath, ['scripts/hosted.mjs', 'staff'], { env, encoding: 'utf8', timeout: 20_000 });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('not valid');
  expect(result.stdout + result.stderr).not.toContain(value);
});
