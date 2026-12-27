// The intake agent: suggests answers to a brief's open questions from the client's website. It saves no brief.
import type { PrismaClient } from '../generated/prisma/client';
import { hideEmails, WebsiteError } from '../clients/website';
import type { Config } from './config';
import type { Model } from './model';
import type { agentProblem } from './providers';
import { AgentError, runAgent } from './run';

/** The only answers a website may suggest, and whether each is a list. */
const FIELDS: Record<string, 'text' | 'list'> = {
  'business.what_they_sell': 'text',
  'business.industry': 'text',
  'business.markets': 'list',
  'business.why_customers_choose_them': 'list',
  'audience.0.who': 'text',
  'audience.0.problem': 'text',
  'offers.0.name': 'text',
  'offers.0.details': 'text',
  'brand.voice': 'text',
  'brand.languages': 'list',
};

type Brief = Record<string, unknown>;
export interface Suggestion {
  field: string;
  value: string | string[];
  quote: string;
}

const isObject = (value: unknown): value is Brief => typeof value === 'object' && value !== null && !Array.isArray(value);

function unanswered(brief: Brief) {
  return Object.keys(FIELDS).filter((field) => {
    const value = field.split('.').reduce<unknown>((at, key) => (at as Brief | undefined)?.[key], brief);
    return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
  });
}

function schemaFor(fields: string[]) {
  const text = { type: 'string', minLength: 1, maxLength: 5_000 };
  const list = { type: 'array', minItems: 1, maxItems: 50, items: text };
  return {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(
      fields.map((field) => [
        field,
        {
          type: 'object',
          additionalProperties: false,
          required: ['value', 'quote'],
          properties: { value: FIELDS[field] === 'list' ? list : text, quote: text },
        },
      ]),
    ),
  };
}

const normal = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** What of a finished run may still be shown: open questions whose quote is really on the page. */
export function suggestionsFor(brief: Brief, run: { input: unknown; output: unknown } | null | undefined): Suggestion[] {
  const { input, output } = run ?? {};
  if (!isObject(input) || typeof input.websiteText !== 'string' || !isObject(output)) return [];
  const page = normal(input.websiteText);
  return unanswered(brief).flatMap((field) => {
    const item = output[field];
    if (!isObject(item)) return [];
    const { value, quote } = item;
    const fits =
      FIELDS[field] === 'list' ? Array.isArray(value) && value.every((v) => typeof v === 'string') : typeof value === 'string';
    if (!fits || typeof quote !== 'string' || !normal(quote) || !page.includes(normal(quote))) return [];
    return [{ field, value: value as string | string[], quote }];
  });
}

interface Deps {
  db: PrismaClient;
  model: Model;
  problem: ReturnType<typeof agentProblem>;
  readWebsite: (url: string) => Promise<{ text: string }>;
  config?: Config;
  promptDir?: string;
}

/** Returns only a status code: it becomes the job's output. */
export async function runIntake({ problem, readWebsite, ...agent }: Deps, clientId: string): Promise<{ status: string }> {
  if (problem) return { status: problem };
  const client = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientId)
    ? await agent.db.clients.findUnique({ where: { id: clientId }, select: { kill_switch: true } })
    : null;
  if (!client) return { status: 'bad_request' };
  // Before the website: with the switch on nothing goes out.
  if (client.kill_switch) return { status: 'kill_switch' };
  const saved = await agent.db.client_briefs.findFirst({
    where: { client_id: clientId },
    orderBy: { version: 'desc' },
    select: { data: true },
  });
  const brief = { ...((saved?.data ?? {}) as Brief) };
  delete brief.sources;

  let websiteText;
  try {
    const website = (brief.business as Brief | undefined)?.website;
    websiteText = (await readWebsite(typeof website === 'string' ? website : '')).text;
  } catch (error) {
    if (error instanceof WebsiteError) return { status: `website_${error.code}` };
    throw error;
  }

  const input = {
    brief: JSON.parse(JSON.stringify(brief, (_key, v: unknown) => (typeof v === 'string' ? hideEmails(v) : v))) as Brief,
    websiteText,
  };
  try {
    await runAgent(agent, { clientId, agent: 'intake', input, schema: schemaFor(unanswered(brief)) });
  } catch (error) {
    if (error instanceof AgentError) return { status: error.code };
    throw error;
  }
  return { status: 'done' };
}
