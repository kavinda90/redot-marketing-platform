// Shared by the P-043 tests: the confirm request, brief ids, audit rows and a way to break the database.
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { sleep, sql, until } from './P-001-helpers';
import type { Send, World } from './P-003-helpers';

export interface Reply {
  status: number;
  json: { version?: number; alreadyConfirmed?: boolean; message?: string; missing?: string[]; invalid?: string[] };
  text: string;
  ms: number;
}

/** POST /api/clients/<id>/confirm with exactly these bytes. `token` overrides the session of `as`. */
export function sendConfirm(w: World, id: string, body: unknown, options: Send & { token?: string } = {}): Promise<Reply> {
  const { as = 'approver', origin = w.origin, length, token } = options;
  const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const headers: Record<string, string | number> = { 'content-type': 'application/json' };
  const session = token ?? (as ? w.staff[as].token : undefined);
  if (session) headers.cookie = `rmp_session=${session}`;
  if (origin !== null) headers.origin = origin;
  if (length === 'omit') headers['transfer-encoding'] = 'chunked';
  else headers['content-length'] = length ?? data.length;
  const began = Date.now();
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = request({ host: '127.0.0.1', port: w.app.port, path: `/api/clients/${id}/confirm`, method: 'POST', headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => {
        answered = true;
        let json = {};
        try {
          json = JSON.parse(text);
        } catch {
          // the status is checked by the caller
        }
        resolve({ status: res.statusCode!, json, text, ms: Date.now() - began });
      });
    });
    req.setTimeout(20_000, () => req.destroy(new Error('the confirm route did not answer within 20 s')));
    // The app may refuse and close before the whole body is written.
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    req.end(data);
  });
}

export const briefId = (w: World, client: string, version = 1) =>
  sql(w.stack.owner, `select id from client_briefs where client_id = '${client}' and version = ${version}`);

export interface Row {
  id: string;
  version: number;
  data: unknown;
  confirmed_by: string | null;
  confirmed_at: string | null;
  created_at: string;
}

export const rows = async (w: World, client: string) =>
  JSON.parse(
    await sql(
      w.stack.owner,
      `select coalesce(json_agg(t order by t.version), '[]') from (
         select id, version, data, confirmed_by, confirmed_at, created_at from client_briefs where client_id = '${client}') t`,
    ),
  ) as Row[];

export interface Audit {
  client_id: string;
  subject: string;
  detail: unknown;
}

export const audits = async (url: string, client: string) =>
  JSON.parse(
    await sql(
      url,
      `select coalesce(json_agg(t order by t.id), '[]') from (
         select id, client_id, subject, detail from audit_log where event = 'brief.confirmed' and client_id = '${client}') t`,
    ),
  ) as Audit[];

export const confirmedCount = async (w: World) =>
  sql(w.stack.owner, `select count(*) from audit_log where event = 'brief.confirmed'`);

/** Makes every write of the brief.confirmed row fail, quoting the brief in the error. */
export async function breakAudit<T>(w: World, run: () => Promise<T>) {
  await sql(
    w.stack.owner,
    `create function public.p043_fail() returns trigger language plpgsql security definer as $$
       begin raise exception 'broken %', (select data from client_briefs where id = new.subject); end $$;
     grant execute on function public.p043_fail() to public;
     create trigger p043_fail before insert on audit_log for each row when (new.event = 'brief.confirmed')
       execute function public.p043_fail()`,
  );
  try {
    return await run();
  } finally {
    await sql(w.stack.owner, 'drop function public.p043_fail() cascade');
  }
}

/** Runs `run` while another session holds the lock taken by `lock`. */
export async function holding<T>(w: World, lock: string, run: () => Promise<T>) {
  const name = `p043hold${Math.random().toString(36).slice(2)}`;
  const holder = spawn('psql', [w.stack.owner, '-Xq', '-c', `set application_name = '${name}'`, '-c', `begin; ${lock}; select pg_sleep(30)`], {
    stdio: 'ignore',
  });
  try {
    await until('the lock to be held', 10_000, async () =>
      Boolean(await sql(w.stack.owner, `select 1 from pg_stat_activity where application_name = '${name}' and wait_event = 'PgSleep'`)),
    );
    return await run();
  } finally {
    holder.kill('SIGKILL');
    await sql(w.stack.owner, `select pg_terminate_backend(pid) from pg_stat_activity where application_name = '${name}'`);
    await sleep(200);
  }
}
