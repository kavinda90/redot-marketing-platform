// Turns a submitted client into a draft brief: trims, drops blanks, validates and marks the sources.
import Ajv2020, { type ErrorObject } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import schema from '../../schemas/client-brief.schema.json';
import { MAY_BE_NONE } from './answers';

const LIMITS = { name: 200, answer: 5_000, post: 20_000, items: 50, cents: 2_147_483_647 };

const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, strictRequired: false });
addFormats.default(ajv);
const validate = ajv.compile(schema);

export const timezones = () => ['UTC', ...Intl.supportedValuesOf('timeZone').filter((zone) => zone !== 'UTC')];
/** Only currencies with two decimals, so that an amount always converts to cents. */
export const currencies = () =>
  Intl.supportedValuesOf('currency').filter(
    (currency) => new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits === 2,
  );

export type Brief = Record<string, unknown>;
export type Fields = Record<string, string>;
export interface Submission {
  id: string;
  name: string;
  timezone: string;
  currency: string;
  brief: Brief;
  pastPosts: string[];
}

interface Node {
  $ref?: string;
  properties?: Record<string, Node>;
  items?: Node;
}

const isObject = (value: unknown): value is Brief => typeof value === 'object' && value !== null && !Array.isArray(value);
const join = (path: string, key: string | number) => (path ? `${path}.${key}` : String(key));

/** Says what is wrong with a text, or returns null. */
export function textProblem(value: string, limit: number) {
  if (value.includes('\0') || /\p{Surrogate}/u.test(value)) return 'Holds a character that cannot be saved.';
  return value.length > limit ? `Must be at most ${limit} characters.` : null;
}

/**
 * Trims texts and drops blanks. It follows the schema, so it never goes deeper than the schema does.
 * `origin` remembers where a list item was, so that messages name the item as it was sent.
 */
function clean(value: unknown, node: Node, path: string, fields: Fields, origin: WeakMap<object, number>): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') {
    const text = value.trim();
    const problem = textProblem(text, LIMITS.answer);
    if (problem) fields[path] ??= problem;
    return text || undefined;
  }
  // An object or list where one answer belongs goes no further: comparing or printing a deep one overflows the stack.
  if (typeof value === 'object' && !node.properties && !node.items && !node.$ref) {
    fields[path] ??= 'This value is not accepted.';
    return undefined;
  }
  if (Array.isArray(value)) {
    if (!node.items && !node.$ref) return value;
    const items = node.items ?? {};
    const kept = value.flatMap((item, index) => {
      const result = clean(item, items, join(path, index), fields, origin);
      if (isObject(result)) origin.set(result, index);
      return result === undefined ? [] : [result];
    });
    // A list over the limit is not validated: looking for repeats compares every pair and blocks the app.
    if (kept.length > LIMITS.items) {
      fields[path] ??= `Must have at most ${LIMITS.items} items.`;
      return undefined;
    }
    return kept.length ? kept : undefined;
  }
  if (isObject(value) && node.properties) {
    const entries = Object.entries(value).flatMap(([key, child]) => {
      if (!Object.hasOwn(node.properties!, key) || key === 'sources') {
        fields[join(path, key)] ??= 'This field is not accepted.';
        return [];
      }
      const result = clean(child, node.properties![key]!, join(path, key), fields, origin);
      return result === undefined ? [] : [[key, result] as const];
    });
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

/** The path of every answer. A list of texts is one answer. */
export function answers(value: unknown, path = ''): [string, unknown][] {
  if (isObject(value) || (Array.isArray(value) && value.some(isObject))) {
    return Object.entries(value as object).flatMap(([key, child]) => answers(child, join(path, key)));
  }
  return [[path, value]];
}

/** The same schema decides what is wrong and what is missing; a draft may only be missing answers. */
function errorsOf(brief: unknown): ErrorObject[] {
  validate(brief);
  return validate.errors ?? [];
}

function sentPath(brief: unknown, instancePath: string, origin: WeakMap<object, number>) {
  let value = brief;
  return instancePath
    .split('/')
    .slice(1)
    .reduce((path, key) => {
      value = (value as Brief)[key];
      return join(path, (isObject(value) ? origin.get(value) : undefined) ?? key);
    }, 'brief');
}

function message(error: ErrorObject) {
  if (error.keyword === 'enum') return 'Choose one of the listed values.';
  if (error.keyword === 'format') return 'Enter a real date as YYYY-MM-DD.';
  if (error.keyword === 'minimum') return `Must be ${error.params.limit} or more.`;
  if (error.keyword === 'type') {
    const type = String(error.params.type).replace(',null', '');
    if (error.instancePath.endsWith('_cents')) return 'Type an amount such as 1500, 1,500 or 1500.50, up to 21,474,836.47.';
    if (type === 'number') return 'Type a number such as 1500 or 12.5, without commas or other text.';
    if (type === 'integer') return 'Type a whole number such as 1500, without commas or other text.';
    return `Must be of type ${type}.`;
  }
  if (error.keyword === 'uniqueItems') return 'Lists the same value twice.';
  return 'This value is not accepted.';
}

function isWebsite(value: unknown) {
  if (typeof value !== 'string' || !/^https?:\/\/\S+$/.test(value)) return false;
  const url = URL.parse(value);
  return url !== null && !url.username && !url.password;
}

/** The checks shared by submitting and editing. Adds a message to `fields` for each bad answer; answers may be missing. */
function readBrief(sent: unknown, fields: Fields) {
  const origin = new WeakMap<object, number>();
  const cleaned = clean(sent, schema as Node, 'brief', fields, origin) ?? {};
  const brief = isObject(cleaned) ? cleaned : {};
  if (!isObject(cleaned)) fields.brief = 'Must be an object.';
  const business = isObject(brief.business) ? brief.business : {};
  const budget = isObject(brief.budget) ? brief.budget : {};
  const goal = isObject(brief.goal) ? brief.goal : {};
  if (!isWebsite(business.website)) {
    fields['brief.business.website'] ??= 'Enter a web address starting with http:// or https://, with no user name or password.';
  }
  const currency = String(budget.currency ?? '');
  if (!currencies().includes(currency)) fields['brief.budget.currency'] ??= 'Choose a currency from the list.';
  const amounts = {
    'brief.budget.monthly_ads_cents': budget.monthly_ads_cents,
    'brief.goal.value_per_result_cents': goal.value_per_result_cents,
  };
  for (const [path, cents] of Object.entries(amounts)) {
    // Only a number can be too large; text such as "1e30" gets the message saying what to type.
    if (typeof cents === 'number' && cents > LIMITS.cents) fields[path] ??= 'This amount is too large.';
  }

  for (const error of errorsOf(brief)) {
    if (error.keyword !== 'required' && error.keyword !== 'if') fields[sentPath(brief, error.instancePath, origin)] ??= message(error);
  }
  return { brief, currency };
}

export function readSubmission(body: unknown): { submission: Submission } | { fields: Fields } {
  // No prototype, so that a field sent as __proto__ is recorded like any other.
  const fields: Fields = Object.create(null);
  const input = isObject(body) ? body : {};
  for (const key of Object.keys(input)) {
    if (!['submissionId', 'name', 'timezone', 'brief', 'pastPosts'].includes(key)) fields[key] = 'This field is not accepted.';
  }

  const id = typeof input.submissionId === 'string' ? input.submissionId.toLowerCase() : '';
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) fields.submissionId = 'Reload the form and try again.';

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const nameProblem = name ? textProblem(name, LIMITS.name) : 'Enter the name.';
  if (nameProblem) fields.name = nameProblem;

  const timezone = typeof input.timezone === 'string' ? input.timezone : '';
  if (!timezones().includes(timezone)) fields.timezone = 'Choose a timezone from the list.';

  const { brief, currency } = readBrief(input.brief, fields);
  let pastPosts: string[] = [];
  const posts = input.pastPosts ?? [];
  if (!Array.isArray(posts)) fields.pastPosts = 'Must be a list.';
  else {
    pastPosts = posts.flatMap((post, index) => {
      const text = typeof post === 'string' ? post.trim() : '';
      const problem = typeof post === 'string' ? textProblem(text, LIMITS.post) : 'Must be text.';
      if (problem) fields[`pastPosts.${index}`] = problem;
      return text ? [text] : [];
    });
    if (pastPosts.length > LIMITS.items) fields.pastPosts = `Must have at most ${LIMITS.items} posts.`;
  }

  if (Object.keys(fields).length) return { fields };
  const sources = Object.fromEntries(answers(brief).map(([path]) => [path, 'staff']));
  return { submission: { id, name, timezone, currency, brief: { ...brief, sources }, pastPosts } };
}

/** Whether a saved brief matches its schema, so that it can be planned from. */
export const isComplete = (brief: unknown) => errorsOf(brief).length === 0;

/** The paths of the saved answers the schema does not accept. Answers that are only missing are not among them. */
export function invalidAnswers(brief: Brief): string[] {
  const paths = errorsOf(brief)
    .filter((error) => error.keyword !== 'required' && error.keyword !== 'if')
    .map((error) => error.instancePath.slice(1).replaceAll('/', '.'));
  return [...new Set(paths)];
}

/** What an edit is compared with: the version it was based on, and what the website suggested for it. */
export interface EditBase {
  currency: string;
  /** Undefined when there is no such version. */
  brief: Brief | undefined;
  suggestions: { field: string; value: string | string[] }[];
}

/** A version number the database can hold. */
export const isVersion = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0 && Number(value) <= LIMITS.cents;

const at = (value: unknown, path: string) => path.split('.').reduce<unknown>((found, key) => (found as Brief | undefined)?.[key], value);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const trimmed = (value: string | string[]) =>
  Array.isArray(value) ? value.map((item) => item.trim()).filter(Boolean) : value.trim();

export function readEdit(body: unknown, base: EditBase): { version: number; brief: Brief } | { fields: Fields } {
  const fields: Fields = Object.create(null);
  const input = isObject(body) ? body : {};
  for (const key of Object.keys(input)) {
    if (!['version', 'brief'].includes(key)) fields[key] = 'This field is not accepted.';
  }
  const { version } = input;
  if (!isVersion(version)) fields.version = 'Reload the page and try again.';

  const { brief, currency } = readBrief(input.brief, fields);
  if (currency !== base.currency) fields['brief.budget.currency'] ??= `The currency of this client is ${base.currency}.`;
  if (Object.keys(fields).length) return { fields };

  // `clean` drops empty lists, so "none" is put back.
  for (const path of MAY_BE_NONE) {
    const sent = at(input.brief, path);
    if (!Array.isArray(sent) || sent.length) continue;
    const [section, key] = path.split('.') as [string, string];
    brief[section] = { ...(brief[section] as Brief | undefined), [key]: [] };
  }

  const before = (base.brief?.sources ?? {}) as Record<string, unknown>;
  const suggested = new Map(base.suggestions.map(({ field, value }) => [field, trimmed(value)]));
  const sources = Object.fromEntries(
    answers(brief).flatMap(([path, value]) => {
      if (same(value, at(base.brief, path))) return Object.hasOwn(before, path) ? [[path, before[path]]] : [];
      return [[path, same(value, suggested.get(path)) ? 'website' : 'staff']];
    }),
  );
  return { version: version as number, brief: { ...brief, sources } };
}

/** The paths of the required answers a saved brief does not have yet. */
export function missingAnswers(brief: Brief): string[] {
  // Empty sections are filled in, so that each answer inside them is named.
  const sections = Object.fromEntries(schema.required.map((key) => [key, key === 'audience' || key === 'offers' ? [{}] : {}]));
  return errorsOf({ ...sections, ...brief })
    .filter((error) => error.keyword === 'required')
    .map((error) => join(error.instancePath.slice(1).replaceAll('/', '.'), error.params.missingProperty as string));
}

/** The saved answers without one of them. */
function without(brief: Brief, path: string) {
  const copy = structuredClone(brief);
  const keys = path.split('.');
  const last = keys.pop()!;
  delete keys.reduce<Brief>((found, key) => found[key] as Brief, copy)[last];
  return copy;
}

/** How far a saved brief is. An answer counts if `missingAnswers` would name it were it not there, so the two agree. */
export function progress(brief: Brief) {
  const missing = missingAnswers(brief);
  const saved = Object.fromEntries(Object.entries(brief).filter(([key]) => key !== 'sources'));
  const answered = answers(saved).filter(([path]) => path && missingAnswers(without(saved, path)).includes(path)).length;
  return { missing, answered, total: answered + missing.length };
}
