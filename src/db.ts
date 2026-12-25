import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client';

// Short enough that the health page answers within 5 seconds when the database does not.
const TIMEOUT_MS = 1_500;

let client: PrismaClient | undefined;

export function db(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  client ??= new PrismaClient({
    adapter: new PrismaPg({ connectionString, connectionTimeoutMillis: TIMEOUT_MS, query_timeout: TIMEOUT_MS }),
  });
  return client;
}
