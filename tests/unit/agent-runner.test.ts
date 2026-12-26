// What the P-004 acceptance tests do not reach.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeModel } from '../../src/agents/fake-model';
import type { Model } from '../../src/agents/model';
import { runAgent } from '../../src/agents/run';
import { PrismaClient } from '../../src/generated/prisma/client';

const CONFIG = {
  models: { m1: { inputCentsPerMillion: 300, outputCentsPerMillion: 1500 } },
  agents: { writer: { model: 'm1', maxOutputTokens: 100, timeoutMs: 5000 } },
};
const reply = (text: string, inputTokens = 10, outputTokens = 10) => ({ text, inputTokens, outputTokens });

const server = new URL(process.env.DATABASE_URL || 'postgres://localhost/postgres');
const urlFor = (name: string) => Object.assign(new URL(server), { pathname: `/${name}` }).toString();
const psql = (query: string) => execFileSync('psql', [urlFor('postgres'), '-Xq', '-v', 'ON_ERROR_STOP=1', '-c', query]);
const dbName = `rmp_p004u_test_${randomBytes(4).toString('hex')}`;

let promptDir = '';
let owner: PrismaClient;
let agentDb: PrismaClient;

const connect = (url: string, options?: string) =>
  new PrismaClient({ adapter: new PrismaPg({ connectionString: url, options }) });

beforeAll(async () => {
  psql(`create database ${dbName}`);
  execFileSync('sh', ['db/migrate.sh'], { env: { ...process.env, DATABASE_URL: urlFor(dbName) }, stdio: 'pipe' });
  owner = connect(urlFor(dbName));
  agentDb = connect(urlFor(dbName), '-c role=rmp_agent');
  promptDir = mkdtempSync(join(tmpdir(), 'p004u-'));
  writeFileSync(join(promptDir, 'writer.md'), 'Write.\n');
}, 120_000);

afterAll(async () => {
  await Promise.all([owner?.$disconnect(), agentDb?.$disconnect()]);
  psql(`drop database if exists ${dbName} with (force)`);
  if (promptDir) rmSync(promptDir, { recursive: true, force: true });
}, 60_000);

const newClient = async () =>
  (await owner.clients.create({ data: { name: 'C', timezone: 'UTC', currency: 'CAD' } })).id;
const rows = (clientId: string) =>
  owner.agent_runs.findMany({ where: { client_id: clientId }, orderBy: { created_at: 'asc' } });
const go = (clientId: string, model: Model, input: unknown = {}, agent = 'writer', schema: object = {}) =>
  runAgent({ db: agentDb, model, config: CONFIG, promptDir }, { clientId, agent, input, schema });

describe('runAgent', () => {
  it.each([
    ['a client id that is not a UUID', 'nope', {}, 'writer', {}],
    ['an agent name from Object.prototype', 'nope', {}, 'constructor', {}],
    ['input that is not JSON', 'nope', undefined, 'writer', {}],
    ['an async schema', 'nope', {}, 'writer', { $async: true, type: 'object' }],
  ])('refuses %s', async (_name, clientId, input, agent, schema) => {
    await expect(go(clientId, fakeModel([]), input, agent, schema)).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('stores null input and output', async () => {
    const clientId = await newClient();
    await expect(go(clientId, fakeModel([reply('null')]), null)).resolves.toMatchObject({ output: null });
    expect((await rows(clientId))[0]).toMatchObject({ status: 'done', input: null, output: null });
  });

  const nest = (levels: number) => `${'{"a":'.repeat(levels)}1${'}'.repeat(levels)}`;

  it('stores input and output nested to the limit', async () => {
    const clientId = await newClient();
    await go(clientId, fakeModel([reply(nest(100))]), JSON.parse(nest(100)));
    expect((await rows(clientId))[0].status).toBe('done');
  });

  it.each([101, 20_000])('refuses input and replies nested %i levels, even with a recursive schema', async (levels) => {
    const clientId = await newClient();
    let deep: unknown = 1;
    for (let i = 0; i < levels; i += 1) deep = { a: deep };
    await expect(go(clientId, fakeModel([]), deep)).rejects.toMatchObject({ code: 'bad_request' });

    const bad = reply(nest(levels), 10, 10);
    const schema = { type: 'object', additionalProperties: { anyOf: [{ type: 'number' }, { $ref: '#' }] } };
    await expect(go(clientId, fakeModel([bad, bad]), {}, 'writer', schema)).rejects.toMatchObject({ code: 'bad_output' });
    expect((await rows(clientId)).map((r) => r.status)).toEqual(['failed', 'failed']);
  });

  it('treats an unpaired surrogate like NUL', async () => {
    const clientId = await newClient();
    const bad = reply('"a\\ud800"');
    await expect(go(clientId, fakeModel([bad, bad]), { 'k\ud800': 'v\u0000' })).rejects.toMatchObject({ code: 'bad_output' });
    expect((await rows(clientId)).map((r) => r.input)).toEqual([{ k: 'v' }, { k: 'v' }]);
  });

  it('keeps the reserved cost when the token counts are unusable', async () => {
    const clientId = await newClient();
    await expect(go(clientId, fakeModel([reply('{}', -1)]))).rejects.toMatchObject({ code: 'model_error' });
    const [row] = await rows(clientId);
    expect(row.status).toBe('failed');
    expect(Number(row.cost_cents)).toBeGreaterThan(0);
  });

  it('does not retry if the kill switch was turned on during the first call', async () => {
    const clientId = await newClient();
    let calls = 0;
    const model: Model = async () => {
      calls += 1;
      await owner.clients.update({ where: { id: clientId }, data: { kill_switch: true } });
      return reply('not json');
    };
    await expect(go(clientId, model)).rejects.toMatchObject({ code: 'kill_switch' });
    expect(calls).toBe(1);
  });
});
