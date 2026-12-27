// Shared by the P-040 tests: the save request, the saved versions and website readings put straight into the database.
/* eslint-disable @typescript-eslint/no-explicit-any -- requests here are deliberately wrong in shape */
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { expect } from 'vitest';
import { sql } from './P-001-helpers';
import { create, submission, type Body, type Send, type World } from './P-003-helpers';

export interface Reply {
  status: number;
  json: { version?: number; alreadySaved?: boolean; message?: string; fields?: Record<string, string> };
  text: string;
  ms: number;
}

/** POST /api/clients/<id>/brief with exactly these bytes. */
export function send(w: World, id: string, body: unknown, options: Send = {}): Promise<Reply> {
  const { as = 'approver', origin = w.origin, length } = options;
  const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const headers: Record<string, string | number> = { 'content-type': 'application/json' };
  if (as) headers.cookie = `rmp_session=${w.staff[as].token}`;
  if (origin !== null) headers.origin = origin;
  if (length === 'omit') headers['transfer-encoding'] = 'chunked';
  else headers['content-length'] = length ?? data.length;
  const began = Date.now();
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = request({ host: '127.0.0.1', port: w.app.port, path: `/api/clients/${id}/brief`, method: 'POST', headers }, (res) => {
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
    req.setTimeout(20_000, () => req.destroy(new Error('the brief route did not answer within 20 s')));
    // The app may refuse and close before the whole body is written.
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    req.end(data);
  });
}

export interface Version {
  version: number;
  data: Record<string, any>;
  confirmed_by: string | null;
}

export const versions = async (w: World, id: string) =>
  JSON.parse(
    await sql(
      w.stack.owner,
      `select coalesce(json_agg(t order by t.version), '[]') from (
         select version, data, confirmed_by, confirmed_at, created_at from client_briefs where client_id = '${id}') t`,
    ),
  ) as Version[];

export const newest = async (w: World, id: string) => (await versions(w, id)).at(-1)!;

/** Every brief row of every client, to show that nothing at all changed. */
export const everyBrief = (w: World) =>
  sql(w.stack.owner, `select coalesce(string_agg(md5(t::text), ',' order by t.id), '') from client_briefs t`);

/** The answers of a saved version, as a request would send them: without `sources`. */
export function answersOf(data: Record<string, any>) {
  const copy = structuredClone(data);
  delete copy.sources;
  return copy;
}

export async function client(w: World, over: Partial<Body> = {}) {
  const body = submission(over);
  const got = await create(w, body);
  return { id: body.submissionId, data: got.briefs[0]!.data };
}

/** A new version of version 1's answers, changed by `edit`, saved through the route. */
export async function save(w: World, id: string, version: number, brief: unknown, options: Send = {}) {
  const reply = await send(w, id, { version, brief }, options);
  expect(reply.status, reply.text).toBe(201);
  expect(reply.json).toEqual({ version: version + 1 });
  return newest(w, id);
}

const literal = (value: unknown) => `$j$${JSON.stringify(value)}$j$::jsonb`;

export const addVersion = (w: World, id: string, version: number, data: unknown) =>
  sql(w.stack.owner, `insert into client_briefs (client_id, version, data) values ('${id}', ${version}, ${literal(data)})`);

export const confirm = (w: World, id: string) =>
  sql(w.stack.owner, `update client_briefs set confirmed_by = '${w.staff.owner.person.id}', confirmed_at = now() where client_id = '${id}'`);

export const suggest = (value: unknown, quote = 'We bake Sourdough bread') => ({ value, quote });
export const PAGE_TEXT = 'We bake   Sourdough bread for families in Vancouver.\nWe answer in English and French.';

/** A finished intake run, as the worker would leave it. */
export const addRun = (w: World, id: string, output: unknown, websiteText = PAGE_TEXT) =>
  sql(
    w.stack.owner,
    `insert into agent_runs (id, client_id, agent, model, prompt_ref, input, output, status)
     values ('${randomUUID()}', '${id}', 'intake', 'm', 'intake.md@0', ${literal({ brief: {}, websiteText })}, ${literal(output)}, 'done')`,
  );
