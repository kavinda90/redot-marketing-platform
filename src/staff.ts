// Changes to staff, shared by the /staff page and the staff command. The database writes the audit
// row, ends sessions, and refuses to remove the last active owner. No Next.js imports here.
import { db } from './db';

export const ROLES = ['owner', 'approver', 'viewer'];

export const isEmail = (email: string) => email.length <= 254 && /^[^\s@\0]+@[^\s@\0]+\.[^\s@\0]+$/.test(email);

export type Change =
  | { action: 'add'; name: string; email: string; role: string }
  | { action: 'role'; id: string; role: string }
  | { action: 'active'; id: string; active: boolean };

export type BadInput = 'name' | 'email' | 'domain' | 'role' | 'person' | 'action';
export type Outcome = 'saved' | 'exists' | 'person' | 'last_owner' | 'not_owner';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** What the page's form asks for, or why it is refused. Only the fields named here are read. */
export function readChange(form: { get(name: string): unknown }, domain: string): Change | BadInput {
  const text = (name: string) => String(form.get(name) ?? '').trim();
  const action = text('change');
  const role = text('role');
  if (action === 'add') {
    const name = text('name');
    const email = text('email').toLowerCase();
    if (!name || [...name].length > 100 || name.includes('\0')) return 'name';
    if (!isEmail(email)) return 'email';
    if (email.split('@')[1] !== domain) return 'domain';
    return ROLES.includes(role) ? { action, name, email, role } : 'role';
  }
  const id = text('id');
  const active = text('active');
  if (action !== 'role' && !(action === 'active' && (active === 'true' || active === 'false'))) return 'action';
  if (!UUID.test(id)) return 'person';
  if (action === 'active') return { action, id, active: active === 'true' };
  return ROLES.includes(role) ? { action: 'role', id, role } : 'role';
}

// The messages raised by the database.
const REFUSALS = [
  ['there must be at least one active owner', 'last_owner'],
  ['only an active owner can change staff', 'not_owner'],
] as const;

/** Which of the database's staff rules refused a write, if one did. */
export function refusal(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  return REFUSALS.find(([raised]) => message.includes(raised))?.[1];
}

/** One write on behalf of a signed-in owner. Throws when the database does not answer. */
export async function changeStaff(actorId: string, change: Change): Promise<Outcome> {
  const client = await db('web');
  try {
    return await client.$transaction(async (tx) => {
      // The database cancels a stuck write before the driver's 1.5 s limit. If the driver gave up
      // first it would drop the rollback, and the pooled connection would stay in the transaction.
      await tx.$queryRaw`select set_config('rmp.actor', ${actorId}, true),
        set_config('statement_timeout', '1300', true),
        set_config('idle_in_transaction_session_timeout', '5000', true)`;
      if (change.action === 'add') {
        const { name, email, role } = change;
        const { count } = await tx.users.createMany({ data: [{ name, email, role }], skipDuplicates: true });
        return count ? 'saved' : 'exists';
      }
      const data = change.action === 'role' ? { role: change.role } : { active: change.active };
      const { count } = await tx.users.updateMany({ where: { id: change.id }, data });
      return count ? 'saved' : 'person';
    });
  } catch (error) {
    const refused = refusal(error);
    if (refused) return refused;
    throw error;
  }
}

export async function listStaff() {
  const client = await db('web');
  return client.users.findMany({
    select: { id: true, name: true, email: true, role: true, active: true },
    orderBy: [{ name: 'asc' }, { email: 'asc' }],
  });
}
