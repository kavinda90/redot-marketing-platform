import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

const envFile = new URL('./.env', import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  // Empty when unset, so that `prisma generate` works without a database.
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
