import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { defineConfig } from 'prisma/config';

const envFile = new URL('./.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

// Prisma's command-line tool, unlike psql, fails when the URL has no username.
// Never log the URL: it may hold a password.
function withUsername(value: string) {
  try {
    const url = new URL(value);
    if (!url.host || url.username || url.searchParams.has('user')) return value;
    url.username = encodeURIComponent(process.env.PGUSER || userInfo().username);
    return url.href;
  } catch {
    // Not a URL, or the system has no entry for this user.
    return value;
  }
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  // Empty when unset, so that `prisma generate` works without a database.
  datasource: { url: withUsername(process.env.DATABASE_URL ?? '') },
});
