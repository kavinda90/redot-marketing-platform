// P-005 criteria 15 to 20: choosing a provider, free models, the prompt limit and the Anthropic adapter.
// `adapters` is taken to be an object keyed by provider name.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { config as realConfig, type Config } from '../../src/agents/config';
import { fakeModel } from '../../src/agents/fake-model';
import { ModelNotCharged, type Model } from '../../src/agents/model';
import { agentProblem, configuredModel } from '../../src/agents/providers';
import { AgentError, runAgent } from '../../src/agents/run';
import { PrismaClient } from '../../src/generated/prisma/client';
import { cleanEnv, createDb, dropDb, run } from './P-001-helpers';

const KEY = 'SENTINELanthropickey';
const ENV = { MARKETING_ANTHROPIC_API_KEY: KEY };
const HAIKU = 'claude-haiku-5-5';

type Call = Parameters<Model>[0] & { effort?: string };
const call = (over: Partial<Call> = {}): Call => ({
  model: HAIKU,
  system: 'SYS',
  messages: [{ role: 'user', content: 'hello' }],
  schema: { type: 'object' },
  maxOutputTokens: 500,
  signal: new AbortController().signal,
  ...over,
});

const message = (over: object = {}) => ({
  content: [{ type: 'text', text: '{"ok":true}' }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 11, output_tokens: 7 },
  ...over,
});

/** A fetch that records each request and always answers the same. */
function fakeFetch(status = 200, body: unknown = message()) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: unknown, init: RequestInit = {}) => {
    requests.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', location: 'https://elsewhere.test/' } });
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

const anthropic = (fetch: typeof globalThis.fetch, env: Record<string, string> = ENV) =>
  configuredModel({ config: realConfig, env, fetch } as never) as Model;

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a failure');
    },
    (e: unknown) => e as Error,
  );

const agent = { maxOutputTokens: 100, timeoutMs: 1000 };
const price = { inputCentsPerMillion: 10, outputCentsPerMillion: 50 };
const withModels = (models: Record<string, object>, agents: Record<string, object>) => ({ models, agents }) as unknown as Config;

function fakeAdapter(paid: boolean, isReady = true) {
  const model = fakeModel(Array.from({ length: 5 }, () => ({ text: '{}', inputTokens: 1, outputTokens: 1 })));
  return { adapter: { paid, ready: () => isReady, connect: () => model }, model };
}

describe('criterion 15: the adapter comes from the model', () => {
  test('criterion 15: two agents reach different adapters through one Model', async () => {
    const one = fakeAdapter(true);
    const two = fakeAdapter(false);
    const config = withModels(
      { a: { provider: 'one', ...price }, b: { provider: 'two', free: true, inputCentsPerMillion: 0, outputCentsPerMillion: 0 } },
      { first: { model: 'a', ...agent }, second: { model: 'b', ...agent } },
    );
    const { fetch, requests } = fakeFetch();
    const model = configuredModel({ config, env: {}, fetch, adapters: { one: one.adapter, two: two.adapter } } as never) as Model;
    await model(call({ model: 'a' }));
    await model(call({ model: 'b' }));
    await model(call({ model: 'b' }));
    expect(one.model.calls.map((c) => c.model)).toEqual(['a']);
    expect(two.model.calls.map((c) => c.model)).toEqual(['b', 'b']);
    expect(requests).toEqual([]);
  });

  test('criterion 15: the intake agent is set to Haiku 5.5 on Anthropic with its prices and limits', () => {
    expect(realConfig.models[HAIKU]).toMatchObject({ provider: 'anthropic', ...price, maxPromptTokens: 100_000 });
    expect(realConfig.agents.intake).toMatchObject({ model: HAIKU, maxOutputTokens: 16_000, timeoutMs: 90_000, effort: 'low' });
    expect(Object.keys(realConfig.agents)).toEqual(['intake']);
  });
});

describe('criterion 16: provider problems', () => {
  const free = { free: true, inputCentsPerMillion: 0, outputCentsPerMillion: 0 };

  test.each([
    ['a missing provider', price],
    ['an unknown provider', { provider: 'ollama-typo', ...price }],
    ['a provider named like an object method', { provider: 'constructor', ...price }],
    ['a free model on Anthropic', { provider: 'anthropic', ...free }],
  ])('criterion 16: %s is bad_provider, and nothing is sent', async (_name, entry) => {
    const config = withModels({ m: entry }, { intake: { model: 'm', ...agent } });
    const { fetch, requests } = fakeFetch();
    expect(agentProblem('intake', { config, env: ENV, fetch } as never)).toBe('bad_provider');
    const model = configuredModel({ config, env: ENV, fetch } as never) as Model;
    expect(await failureOf(model(call({ model: 'm' })))).toBeInstanceOf(ModelNotCharged);
    expect(requests).toEqual([]);
  });

  test.each([
    ['no key', {}],
    ['an empty key', { MARKETING_ANTHROPIC_API_KEY: '' }],
    ['only the key Claude Code uses', { ANTHROPIC_API_KEY: KEY }],
  ])('criterion 16: %s is not_set_up, and nothing is sent', async (_name, env: Record<string, string>) => {
    const { fetch, requests } = fakeFetch();
    expect(agentProblem('intake', { config: realConfig, env, fetch } as never)).toBe('not_set_up');
    expect(await failureOf(anthropic(fetch, env)(call()))).toBeInstanceOf(ModelNotCharged);
    expect(requests).toEqual([]);
  });

  test('criterion 16: with a key there is no problem', () => {
    expect(agentProblem('intake', { config: realConfig, env: ENV } as never)).toBeUndefined();
  });

  test('criterion 16: an adapter that needs no key is ready without one', () => {
    const config = withModels({ m: { provider: 'local', ...free } }, { intake: { model: 'm', ...agent } });
    expect(agentProblem('intake', { config, env: {}, adapters: { local: fakeAdapter(false).adapter } } as never)).toBeUndefined();
  });
});

describe('criteria 17 and 18: runAgent', () => {
  let dbName = '';
  let owner: PrismaClient;
  let agentDb: PrismaClient;
  let promptDir = '';

  beforeAll(async () => {
    const created = await createDb('p005r');
    dbName = created.name;
    const migrated = await run('sh', ['db/migrate.sh'], cleanEnv({ DATABASE_URL: created.url }));
    if (migrated.code !== 0) throw new Error(migrated.output);
    owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: created.url }) });
    agentDb = new PrismaClient({ adapter: new PrismaPg({ connectionString: created.url, options: '-c role=rmp_agent' }) });
    promptDir = mkdtempSync(join(tmpdir(), 'p005-prompts-'));
    writeFileSync(join(promptDir, 'writer.md'), 'Write.\n');
  }, 120_000);

  afterAll(async () => {
    await owner?.$disconnect();
    await agentDb?.$disconnect();
    if (dbName) await dropDb(dbName);
    if (promptDir) rmSync(promptDir, { recursive: true, force: true });
  }, 60_000);

  const newClient = async (data: { monthly_llm_cap_cents?: number; kill_switch?: boolean } = {}) =>
    (await owner.clients.create({ data: { name: 'C', timezone: 'UTC', currency: 'CAD', ...data } })).id;
  const runs = (clientId: string) => owner.agent_runs.findMany({ where: { client_id: clientId } });
  const SCHEMA = { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } };
  const reply = (text = '{"ok":true}') => ({ text, inputTokens: 1000, outputTokens: 500 });
  const FREE = { free: true, inputCentsPerMillion: 0, outputCentsPerMillion: 0 };

  const go = (clientId: string, model: Model, entry: object = price, settings: object = {}, input: unknown = { topic: 'x' }) =>
    runAgent(
      { db: agentDb, model, promptDir, config: withModels({ m: entry }, { writer: { model: 'm', ...agent, ...settings } }) },
      { clientId, agent: 'writer', input, schema: SCHEMA },
    );

  const codeOf = async (promise: Promise<unknown>) => {
    const error = await failureOf(promise);
    expect(error).toBeInstanceOf(AgentError);
    return (error as AgentError).code;
  };

  test('criterion 17: a free model has a row costing 0, even with a cap of 0', async () => {
    const id = await newClient({ monthly_llm_cap_cents: 0 });
    const result = await go(id, fakeModel([reply()]), FREE);
    expect(result.costCents).toBe(0);
    const [row] = await runs(id);
    expect(row!.status).toBe('done');
    expect(Number(row!.cost_cents)).toBe(0);
  });

  test('criterion 17: a free model still obeys the kill switch, the schema and the time limit', async () => {
    const stopped = await newClient({ kill_switch: true });
    const unused = fakeModel([reply()]);
    expect(await codeOf(go(stopped, unused, FREE))).toBe('kill_switch');
    expect(unused.calls).toEqual([]);
    expect(await codeOf(go(await newClient(), fakeModel([reply('{}'), reply('{}')]), FREE))).toBe('bad_output');
    expect(await codeOf(go(await newClient(), fakeModel(['hang']), FREE, { timeoutMs: 100 }))).toBe('timeout');
  });

  test.each([
    ['zero prices without the mark', { inputCentsPerMillion: 0, outputCentsPerMillion: 0 }],
    ['free: false with zero prices', { ...FREE, free: false }],
    ['free as a text', { ...FREE, free: 'true' }],
    ['no prices', {}],
    ['no prices but marked free', { free: true }],
    ['one missing price but marked free', { free: true, inputCentsPerMillion: 0 }],
    ['negative prices', { inputCentsPerMillion: -1, outputCentsPerMillion: -1 }],
    ['marked free with an input price', { ...FREE, inputCentsPerMillion: 10 }],
    ['marked free with an output price', { ...FREE, outputCentsPerMillion: 10 }],
    ['marked free with a negative price', { ...FREE, inputCentsPerMillion: -1 }],
  ])('criterion 17: %s is bad_request, with no call or row', async (_name, entry) => {
    const id = await newClient();
    const model = fakeModel([reply()]);
    expect(await codeOf(go(id, model, entry))).toBe('bad_request');
    expect(model.calls).toEqual([]);
    expect(await runs(id)).toEqual([]);
  });

  /** The UTF-8 bytes of the prompt runAgent sends for this input. */
  async function promptBytes(input: unknown) {
    const model = fakeModel([reply()]);
    await go(await newClient(), model, price, {}, input);
    const sent = model.calls[0]!;
    return sent.messages.reduce((n, m) => n + Buffer.byteLength(m.content), Buffer.byteLength(sent.system));
  }

  test('criterion 18: the limit counts UTF-8 bytes plus 1,000', async () => {
    const input = { topic: 'é€🍞'.repeat(500) };
    const bytes = await promptBytes(input);
    await go(await newClient(), fakeModel([reply()]), { ...price, maxPromptTokens: bytes + 1000 }, {}, input);

    const id = await newClient();
    const model = fakeModel([reply()]);
    expect(await codeOf(go(id, model, { ...price, maxPromptTokens: bytes + 999 }, {}, input))).toBe('too_long');
    expect(model.calls).toEqual([]);
    expect(await runs(id)).toEqual([]);
  });

  test('criterion 18: the retry is checked too', async () => {
    const input = { topic: 'x' };
    const bytes = await promptBytes(input);
    const id = await newClient();
    const model = fakeModel([reply('not json'), reply()]);
    expect(await codeOf(go(id, model, { ...price, maxPromptTokens: bytes + 1000 }, {}, input))).toBe('too_long');
    expect(model.calls).toHaveLength(1);
    expect(await runs(id)).toHaveLength(1);
  });

  test('criterion 19: the agent effort setting reaches the Model call, and is absent when unset', async () => {
    const model = fakeModel([reply(), reply()]);
    await go(await newClient(), model, price, { effort: 'low' });
    await go(await newClient(), model, price);
    expect((model.calls[0] as Call).effort).toBe('low');
    expect((model.calls[1] as Call).effort).toBeUndefined();
  });

  // The adapter looks the model up in its own config, so give it one that names `m`.
  const anthropicFor = (fetch: typeof globalThis.fetch) =>
    configuredModel({ config: withModels({ m: { provider: 'anthropic', ...price } }, {}), env: ENV, fetch } as never) as Model;

  test.each([
    ['max_tokens', 200, message({ stop_reason: 'max_tokens' }), true],
    ['refusal', 200, message({ stop_reason: 'refusal' }), true],
    ['a server error', 500, { error: 'x' }, true],
    ['a rate limit', 429, { error: 'x' }, false],
  ])('criterion 20: after %s the row is failed, with the right cost', async (_name, status, body, charged) => {
    const id = await newClient();
    expect(await codeOf(go(id, anthropicFor(fakeFetch(status, body).fetch), { ...price, provider: 'anthropic' }))).toBe('model_error');
    const rows = await runs(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('failed');
    if (charged) expect(Number(rows[0]!.cost_cents)).toBeGreaterThan(0);
    else expect(Number(rows[0]!.cost_cents)).toBe(0);
  });
});

describe('criterion 19: the Anthropic request', () => {
  test('criterion 19: one POST to the fixed address, no redirects, the key only in a header', async () => {
    const { fetch, requests } = fakeFetch();
    const env = { ...ENV, ANTHROPIC_BASE_URL: 'https://evil.test', MARKETING_ANTHROPIC_BASE_URL: 'https://evil.test' };
    await anthropic(fetch, env)(call());
    expect(requests).toHaveLength(1);
    const { url, init } = requests[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.method).toBe('POST');
    expect(['manual', 'error']).toContain(init.redirect);
    expect(new Headers(init.headers).get('x-api-key')).toBe(KEY);
    expect(url + String(init.body)).not.toContain(KEY);
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: HAIKU, max_tokens: 500, messages: [{ role: 'user', content: 'hello' }] });
    expect(JSON.stringify(body.system)).toContain('SYS');
    expect(body).not.toHaveProperty('output_config');
  });

  test('criterion 19: effort is sent only when set', async () => {
    const { fetch, requests } = fakeFetch();
    await anthropic(fetch)(call({ effort: 'low' }));
    expect(JSON.parse(String(requests[0]!.init.body)).output_config).toEqual({ effort: 'low' });
  });

  test.each([200, 302, 307, 400, 401, 429, 500, 503, 529])('criterion 19: status %d makes one request only', async (status) => {
    const { fetch, requests } = fakeFetch(status, status === 200 ? message({ stop_reason: 'max_tokens' }) : {});
    await failureOf(anthropic(fetch)(call()));
    expect(requests).toHaveLength(1);
  });

  test('criterion 19: a network failure is not retried and is not called uncharged', async () => {
    let count = 0;
    const fetch = (async () => {
      count += 1;
      throw new TypeError('fetch failed');
    }) as typeof globalThis.fetch;
    expect(await failureOf(anthropic(fetch)(call()))).not.toBeInstanceOf(ModelNotCharged);
    expect(count).toBe(1);
  });
});

describe('criterion 20: the Anthropic reply', () => {
  test('criterion 20: only text blocks are joined', async () => {
    const content = [
      { type: 'thinking', thinking: 'SENTINELthought', signature: 's', text: 'SENTINELthought' },
      { type: 'text', text: '{"ok":' },
      { type: 'redacted_thinking', data: 'zz' },
      { type: 'text', text: 'true}' },
    ];
    const reply = await anthropic(fakeFetch(200, message({ content })).fetch)(call());
    expect(reply).toEqual({ text: '{"ok":true}', inputTokens: 11, outputTokens: 7 });
  });

  test.each(['refusal', 'max_tokens', 'schema_enforcement_failed', 'stop_sequence', 'tool_use', 'pause_turn', null])(
    'criterion 20: stop_reason %s throws an ordinary error',
    async (stop_reason) => {
      const error = await failureOf(anthropic(fakeFetch(200, message({ stop_reason })).fetch)(call()));
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(ModelNotCharged);
    },
  );

  test.each([400, 401, 402, 403, 404, 413, 429])('criterion 20: status %d is not charged', async (status) => {
    expect(await failureOf(anthropic(fakeFetch(status, {}).fetch)(call()))).toBeInstanceOf(ModelNotCharged);
  });

  test.each([302, 408, 409, 500, 502, 503, 504, 529])('criterion 20: status %d counts as charged', async (status) => {
    const error = await failureOf(anthropic(fakeFetch(status, message()).fetch)(call()));
    expect(error).not.toBeInstanceOf(ModelNotCharged);
  });

  test('criterion 20: the abort signal stops the request', async () => {
    const controller = new AbortController();
    const fetch = ((_url: unknown, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof globalThis.fetch;
    const pending = failureOf(anthropic(fetch)(call({ signal: controller.signal })));
    setTimeout(() => controller.abort(), 50);
    expect(await pending).not.toBeInstanceOf(ModelNotCharged);
  });
});
