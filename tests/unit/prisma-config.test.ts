import { afterEach, expect, test, vi } from 'vitest';

vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  userInfo: () => {
    throw new Error('no entry for this user');
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function resolvedUrl(databaseUrl: string, pgUser: string) {
  vi.stubEnv('DATABASE_URL', databaseUrl);
  vi.stubEnv('PGUSER', pgUser);
  const { default: config } = await import('../../prisma.config');
  return config.datasource?.url;
}

test('passes the URL on unchanged when the operating system user is unknown', async () => {
  expect(await resolvedUrl('postgres://localhost/rmp_dev', '')).toBe('postgres://localhost/rmp_dev');
});

test('does not ask for the operating system user when PGUSER is set', async () => {
  expect(await resolvedUrl('postgres://localhost/rmp_dev', 'someone')).toBe('postgres://someone@localhost/rmp_dev');
});

test('leaves a URL with no host as given', async () => {
  expect(await resolvedUrl('postgres:///rmp_dev', 'someone')).toBe('postgres:///rmp_dev');
});
