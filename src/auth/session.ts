// Sessions and the one role check. The database holds a hash of each token, never the token.
import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { db } from '../db';

export const SESSION_COOKIE = 'rmp_session';
export const SESSION_SECONDS = 12 * 60 * 60;

const LEVELS = { viewer: 1, approver: 2, owner: 3 };
export type Role = keyof typeof LEVELS;
export interface Person {
  id: string;
  name: string;
  role: Role;
}

export interface Claims {
  iss: string;
  sub: string;
  email?: unknown;
  email_verified?: unknown;
}
export type Refusal = 'email_missing' | 'email_unverified' | 'other_domain' | 'unknown_person' | 'inactive' | 'other_account';

const hash = (token: string) => createHash('sha256').update(token).digest();

/** Links the account on first sign-in and adds a session, or says why not. */
export async function signIn(claims: Claims, domain: string): Promise<{ token: string } | { refused: Refusal }> {
  const { iss, sub } = claims;
  if (typeof claims.email !== 'string') return { refused: 'email_missing' };
  if (claims.email_verified !== true) return { refused: 'email_unverified' };
  const email = claims.email.toLowerCase();
  const parts = email.split('@');
  if (parts.length !== 2 || parts[1] !== domain) return { refused: 'other_domain' };

  const client = await db('web');
  return client.$transaction(async (tx) => {
    // Locked, so that of two accounts signing in first at once only one is linked.
    const [person] = await tx.$queryRaw<
      { id: string; active: boolean; auth_issuer: string | null; auth_subject: string | null }[]
    >`select id, active, auth_issuer, auth_subject from users where email = ${email} for update`;
    if (!person) return { refused: 'unknown_person' as const };
    if (!person.active) return { refused: 'inactive' as const };
    if (person.auth_subject === null) {
      const taken = await tx.users.count({ where: { auth_issuer: iss, auth_subject: sub } });
      if (taken) return { refused: 'other_account' as const };
      await tx.users.update({ where: { id: person.id }, data: { auth_issuer: iss, auth_subject: sub } });
    } else if (person.auth_issuer !== iss || person.auth_subject !== sub) {
      return { refused: 'other_account' as const };
    }
    const token = randomBytes(32).toString('base64url');
    await tx.$executeRaw`insert into sessions (token_hash, user_id, expires_at)
      values (${hash(token)}, ${person.id}::uuid, now() + make_interval(secs => ${SESSION_SECONDS}))`;
    return { token };
  });
}

/** The role check. Reads the person afresh on every call, and refuses when the database cannot answer. */
export async function checkRole(token: string, minimum: Role): Promise<Person | 'signed_out' | 'forbidden'> {
  if (!token) return 'signed_out';
  let person: Person | undefined;
  try {
    const client = await db('web');
    [person] = await client.$queryRaw<Person[]>`
      select u.id, u.name, u.role from sessions s join users u on u.id = s.user_id
      where s.token_hash = ${hash(token)} and s.expires_at > now() and u.active`;
  } catch {
    console.error('session check: the database did not answer');
    // Thrown, so that a caller cannot mistake it for signed out. The driver's message is left behind.
    throw new Error('The session check could not reach the database.');
  }
  if (!person) return 'signed_out';
  return LEVELS[person.role] >= LEVELS[minimum] ? person : 'forbidden';
}

/** For pages: returns the signed-in person, or redirects. Every page calls this itself. */
export async function requireRole(minimum: Role): Promise<Person> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? '';
  // A page that cannot check the session is refused like a signed-out one.
  const person = await checkRole(token, minimum).catch(() => 'signed_out' as const);
  if (person === 'signed_out') redirect('/sign-in');
  if (person === 'forbidden') redirect('/?message=forbidden');
  return person;
}

export async function endSession(token: string): Promise<void> {
  const client = await db('web');
  await client.$executeRaw`delete from sessions where token_hash = ${hash(token)}`;
}
