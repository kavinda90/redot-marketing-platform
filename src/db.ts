import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client';

// Short enough that the health page answers within 5 seconds when the database does not.
const TIMEOUT_MS = 1_500;

export type Part = 'web' | 'agent' | 'executor' | 'queue';

/**
 * When the database is slow the driver can give up on a rollback and still return the connection to
 * the pool, where the next write would join the old transaction and be lost with it. Such a
 * connection is closed instead, so the database rolls back.
 */
class Adapter extends PrismaPg {
  async connect() {
    const adapter = await super.connect();
    // The pool checks for an ending client just after this event, and removes it.
    adapter.underlyingDriver().on('release', (_error, client) => {
      if (client.getTransactionStatus() !== 'I') void client.end();
    });
    return adapter;
  }
}

/**
 * A client on this part's own URL, returned only once the login is proven to be that part's.
 * Errors name the variable and never carry the URL or the driver's message.
 */
export async function open(part: Part): Promise<PrismaClient> {
  const variable = `${part.toUpperCase()}_DATABASE_URL`;
  const role = `rmp_${part}`;
  const connectionString = process.env[variable];
  if (!connectionString) throw new Error(`${variable} is not set. Run \`npm run setup\`.`);

  let client: PrismaClient | undefined;
  let allowed: boolean | undefined;
  try {
    client = new PrismaClient({
      adapter: new Adapter({
        connectionString,
        // Prisma's adapter drops a time's offset without converting it, so times are right only in UTC.
        options: '-c TimeZone=UTC',
        connectionTimeoutMillis: TIMEOUT_MS,
        query_timeout: TIMEOUT_MS,
        // For a database that never hears the connection close.
        idle_in_transaction_session_timeout: 5_000,
      }),
    });
    // session_user is checked too: an owner connection that only switched role must not pass.
    const rows = await client.$queryRaw<{ allowed: boolean }[]>`
      select current_user = ${role} and not s.rolsuper and not exists (
        select from pg_roles r
        where r.rolname in ('rmp_web', 'rmp_agent', 'rmp_executor', 'rmp_queue') and r.rolname <> ${role}
          and pg_has_role(session_user, r.oid, 'member')) as allowed
      from pg_roles s where s.rolname = session_user`;
    allowed = rows[0]?.allowed;
  } catch {
    await client?.$disconnect();
    throw new Error(`Could not connect to the database with ${variable}.`);
  }
  if (!allowed) {
    await client.$disconnect();
    throw new Error(`${variable} must use the ${role} login that \`npm run setup\` creates.`);
  }
  return client;
}

const clients: Partial<Record<Part, Promise<PrismaClient>>> = {};

/** The shared client for one part. A failed check is tried again on the next call. */
export function db(part: Part): Promise<PrismaClient> {
  return (clients[part] ??= open(part).catch((error: Error) => {
    delete clients[part];
    throw error;
  }));
}
