// The automatic checks on a draft. Pure code. A false alarm costs a rewrite; a miss reaches a human unmarked.
import { currencies } from '../clients/brief';

export type DraftChannel = 'facebook' | 'instagram' | 'blog' | 'email';

/** The fields of a schema-valid draft. Which of the texts are there depends on the channel. */
export interface Draft {
  text?: string;
  hashtags?: string[];
  title?: string;
  summary?: string;
  body?: string;
  subject?: string;
  preview_text?: string;
  button_label?: string;
  image_idea?: string;
  facts: { claim: string; quote: string }[];
  needs_from_client: string[];
}

type Field = Exclude<keyof Draft, 'hashtags' | 'facts' | 'needs_from_client'>;
const POST = { limits: { text: 2000 }, hashtags: 3 };
const RULES: Record<DraftChannel, { limits: Partial<Record<Field, number>>; hashtags?: number }> = {
  facebook: POST,
  instagram: { ...POST, hashtags: 10 },
  blog: { limits: { title: 70, summary: 160, body: 12_000 } },
  email: { limits: { subject: 60, preview_text: 100, body: 5000, button_label: 30 } },
};

const flat = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
/** As a reader sees it: no Markdown emphasis or code marks, and straight apostrophes. */
const asRead = (text: string) => flat(text.replace(/[*_~`]/g, '').replace(/[‘’ʼ]/g, "'"));

// The lookbehind starts a match only at the start of a run, which keeps a long run without @ fast.
const EMAIL = /(?<![^\s@<>()[\]"',;:])[^\s@<>()[\]"',;:]+@[^\s@<>()[\]"',;:]+\.\p{L}{2,}/gu;
// A name ended by a space, `/` or `>`, then anything up to `>`. Not <https://…> or <name@host>, which are Markdown links.
const HTML = /<\/?[a-z](?![^\s/<>]*(?:@|:\/\/))[^\s/<>]*(?=[\s/>])[^>]*>|<!--/gi;

// The label may hold one pair of brackets, and the target pairs of parentheses.
const LINK = /\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*<?((?:[^\s()<>]|\([^\s()]*\))*)>?([^()]*)\)/g;
const DEFINITION = /^ {0,3}\[([^\]]+)\]:[ \t]*<?((?:https?:|www\.)[^\s>]*)>?(.*)$/gim;
const anyCase = (pattern: string) => pattern.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const HOST = String.raw`(?<![\p{L}\p{M}\p{N}@.-])(?:[\p{L}\p{M}\p{N}-]+\.)+`;
// Any two-letter country ending, but not a capitalised one: "today.We" is a missing space.
const ENDING = `(?:${anyCase('com|net|org|shop|store|info|biz|app|dev|online|site|xyz|link|page|blog|club|cafe|bakery')}|[a-z]{2}|[A-Z]{2})`;
// Typographic quotes (’ too), dashes and the ellipsis touch an address but are no part of it.
const IN_ADDRESS = String.raw`[^\s<>"'\x60[\]\p{Pi}\p{Pf}‚„…–—]`;
const PATH = String.raw`\/${IN_ADDRESS}*`;
// With a scheme or `www.`; a bare host with a known ending; or a bare host with any ending and a path.
const ADDRESS = new RegExp(
  String.raw`(?:${anyCase('https?')}:\/\/|${anyCase('www')}\.)${IN_ADDRESS}+` +
    String.raw`|${HOST}${ENDING}(?![\p{L}\p{M}\p{N}-])(?:${PATH})?|${HOST}\p{L}{2,}${PATH}`,
  'gu',
);

/** Without the punctuation around it or a final `/`, and with the scheme and host in lower case. */
function address(found: string) {
  let url = found;
  for (;;) {
    const last = url.at(-1) ?? '';
    const unopened = last === ')' && url.split('(').length < url.split(')').length;
    if (!unopened && !'.,;:!?*_~'.includes(last || ' ')) break;
    url = url.slice(0, -1);
  }
  return url.replace(/\/$/, '').replace(/^(?:https?:\/\/)?[^/?#]+/i, (start) => start.toLowerCase());
}

/** The addresses and placeholders of one text, and the text without its addresses. */
function parts(text: string) {
  const labels = new Set<string>();
  const targets: string[] = [];
  // What follows a target: a title, shown on hover, or plain words if this is no link after all.
  const after: string[] = [];
  let rest = text.replace(DEFINITION, (_all, label: string, target: string, tail: string) => {
    labels.add(flat(label));
    targets.push(target);
    after.push(tail);
    return '';
  });
  rest = rest.replace(LINK, (_all, label: string, target: string, tail: string) => {
    targets.push(target);
    after.push(tail);
    return label;
  });
  // A reference link: [label][reference] or [reference].
  rest = rest.replace(/\[([^[\]]*)\](?:\[([^[\]]*)\])?/g, (all, label: string, reference?: string) =>
    labels.has(flat(reference || label)) ? label : all,
  );
  // At the end, so that it is checked without splitting the sentence around its link.
  rest = [rest, ...after.filter((tail) => tail.trim())].join('\n|\n');
  const plain = rest.replace(EMAIL, ' ');
  const addresses = [...targets.filter((t) => !t.startsWith('mailto:')), ...(plain.match(ADDRESS) ?? [])];
  return {
    addresses: addresses.map((found) => ({ found, url: address(found) })),
    placeholders: rest.match(/\[[^[\]]*\]/g) ?? [],
    words: plain.replace(ADDRESS, ' '),
    linksAsLabels: rest,
  };
}

const anyOf = (patterns: string[]) => patterns.map(anyCase).join('|');
// A short form or word after a number, as in $12k or 12 million, and what it multiplies by.
const SCALES = [
  { short: 'k|K', long: anyOf(['thousand', 'tausend', 'mille', 'mil']), factor: 1e3 },
  { short: 'm|M', long: anyOf(['millions?', 'millionen', 'millón', 'millones', 'mio']), factor: 1e6 },
  { short: 'bn', long: anyOf(['billions?', 'milliards?', 'milliarden?', 'mrd']), factor: 1e9 },
];
// A short form is attached to its number, so that "5 m" and "5km" stay as they are.
const SCALE =
  `(?:(?:${SCALES.map((s) => s.short).join('|')})(?![\\p{L}\\p{N}²³])` +
  `|[\\s-]?(?:${SCALES.map((s) => s.long).join('|')})(?!\\p{L}))`;
// The second alternative is a price written without its zero, as in $.99. ",-" stands for no cents.
// Thousands may be grouped by a space or by an apostrophe, straight or curly, as in CHF 1'999.
const DIGITS = String.raw`(?:(?:\d{1,3}(?:(?:[ \u00a0\u202f]\d{3}(?!\d))+|(?:['‘’ʼ]\d{3}(?!\d))+)|\d+)(?:[.,]\d+)*|(?<![\p{L}\p{N}.,])\.\d+)`;
const NUMBER = String.raw`${DIGITS}(?:[.,][-–—]+(?![\p{L}\p{N}]))?(?:${SCALE})?`;
const RANGE = `${NUMBER}(?:\\s?[-–—]\\s?${NUMBER})?`;
// Written signs that are not codes. R is the rand only directly before a number, and Fr also means Friday in German.
const SIGNS = String.raw`[Kk][Rr]|[Zz][Łł]|[Kk][Čč]|Rs|RS|RM|Fr|R(?=\.?\s?\d)`;
// Codes count only in capitals, so that "all 3", "top 10" and "try 2" are ordinary text.
const CODE = `(?:${currencies().join('|')}|${SIGNS})`;
// After a number, as in "99 usd", a code counts in lower case too, unless it is also a common word.
const WORD_CODES = ['ALL', 'BAM', 'BOB', 'CUP', 'GEL', 'MAD', 'MOP', 'PEN', 'RON', 'SOS', 'TOP', 'TRY'];
const LOWER_CODE = currencies()
  .filter((code) => !WORD_CODES.includes(code))
  .join('|')
  .toLowerCase();
const BEFORE = `(?:\\p{Sc}|(?<!\\p{L})${CODE}\\.?)\\s?`;
// English, French, Spanish and German. A space in these stands for any white space.
const PERCENT = ['per ?cent', 'pour[ -]?cent', 'por ?cien(?:to)?', 'prozent(?:ig(?:em|en|er|es|e)?)?']
  .map((words) => anyCase(words).replaceAll(' ', '\\s'))
  .join('|');
// Common words for money, in any case. Not "won", "real" or a bare "pound", which is mostly a weight.
const MONEY = anyOf([
  ...['dollars?', 'euros?', 'cents?', 'pounds? sterling', 'pence', 'francs?', 'franken', 'pesos?', 'yen', 'yuan', 'rupees?'],
  ...['rupiah', 'kron(?:a|or|e|er|ur)', 'crowns?', 'z[łŁ]ot(?:y|ys|ych|e)', 'rand', 'reais', 'reales', 'r(?:ou|u)bles?'],
  ...['liras?', 'lei', 'dirhams?', 'dinars?', 'riyals?', 'shekels?', 'baht', 'ringgit', 'forints?', 'korunas?'],
]).replaceAll(' ', '\\s');
const UNIT = `(?:${CODE}|${LOWER_CODE}|${PERCENT}|${MONEY})(?!\\p{L})`;
// A word may be joined by a hyphen, as in "a 15-percent discount".
// "de" and "d'" as in "12 millions d'euros".
const AFTER = `(?:\\s?(?:\\p{Sc}|[%％])|[\\s-]?(?:de\\s+|d['’])?${UNIT})`;
// The ends of a range in words, as in "10 to 50%" or "$47 to 99". "and" joins two numbers only after "between".
const words = (pattern: string) => anyCase(pattern).replaceAll(' ', '\\s+');
const TO = `(?:${words('to|up to|or|a|ou|o|bis|oder')}|[àÀ])`;
const FIRST = `(?<!\\p{L})(?:${words('between|entre|zwischen')})\\s+`;
const BETWEEN = `(?<=${FIRST})`;
const AND = `(?:${words('and|et|y|und')})`;
const LOWER = `(?:${NUMBER}\\s+${TO}|${BETWEEN}${NUMBER}\\s+${AND})\\s+`;
// The upper end after a sign, as in "between $47 and 99". One with its own sign is a price by itself.
const UPPER = `(?:\\s+${TO}|(?<=${FIRST}${BEFORE}${RANGE})\\s+${AND})\\s+${RANGE}(?![\\p{L}\\p{N}])`;
const START = `(?<![\\d.,])(?:${LOWER})?`;
const PRICE = new RegExp(`(?:${START})?${BEFORE}${RANGE}(?:${UPPER})?(?:${AFTER})?|${START}${RANGE}${AFTER}`, 'gu');
const NUMBERS = new RegExp(NUMBER, 'gu');

/** The number a text such as 1,200.50 or 47,99 stands for. */
function amount(written: string): number {
  const scale = /\p{L}+$/u.exec(written)?.[0];
  if (scale) {
    const { factor } = SCALES.find((s) => new RegExp(`^(?:${s.short}|${s.long})$`, 'u').test(scale))!;
    const times = amount(written.slice(0, -scale.length).replace(/[\s-]+$/, ''));
    return Math.round(times * factor * 100) / 100;
  }
  const digits = written.replace(/[\s'‘’ʼ]/g, '');
  // Before ",-" there are no cents, so every dot or comma groups thousands.
  if (/[-–—]$/.test(digits)) return Number(digits.replace(/\D/g, ''));
  const dot = digits.lastIndexOf('.');
  const comma = digits.lastIndexOf(',');
  if (comma > dot && !(dot === -1 && /,\d{3}$/.test(digits))) {
    return Number(`${digits.slice(0, comma).replace(/[.,]/g, '')}.${digits.slice(comma + 1)}`);
  }
  const whole = digits.replaceAll(',', '');
  return Number(whole.split('.').length > 2 ? whole.replaceAll('.', '') : whole);
}

/** Every number in a text. Digits split by spaces count both together and apart, and dates do not count. */
const numbersIn = (text: string) =>
  (text.replace(/\d{4}-\d{2}-\d{2}/g, ' ').match(NUMBERS) ?? []).flatMap((n) =>
    // With a scale, the digits alone are a different number.
    (/\p{L}$/u.test(n) ? [n] : [n, ...n.split(/\s/)]).map(amount),
  );

/** What is wrong with the draft, one message for each broken rule and text. `known` is what the writer was told. */
export function draftProblems(channel: DraftChannel, draft: Draft, known: string[], bannedClaims: string[]): string[] {
  const problems = new Set<string>();
  const { limits, hashtags: mostTags } = RULES[channel];
  const knownFlat = known.map(flat);
  const knownNumbers = new Set(known.flatMap(numbersIn));
  const knownUrls = new Set(known.flatMap((text) => parts(text).addresses.map((a) => a.url)));
  for (const url of [...knownUrls]) knownUrls.add(url.replace(/^https?:\/\//i, ''));

  for (const [field, limit] of Object.entries(limits)) {
    const length = [...(draft[field as Field] ?? '')].length;
    if (length > limit) problems.add(`${field} has ${length} characters; the most is ${limit}.`);
  }

  // What may be seen by the public. `facts` and `needs_from_client` are notes to staff.
  const shown = [...Object.keys(limits).map((field) => draft[field as Field]), draft.image_idea, ...(draft.hashtags ?? [])];
  for (const text of shown) {
    if (!text) continue;
    const { addresses, placeholders, words, linksAsLabels } = parts(text);
    // The text as written too, so that a claim inside a link target still counts.
    const readings = [text, linksAsLabels].map(asRead);
    for (const claim of bannedClaims) {
      const wanted = asRead(claim);
      if (wanted && readings.some((reading) => reading.includes(wanted))) problems.add(`Banned claim: "${claim}".`);
    }
    // Without Markdown emphasis, which would split "**15**%".
    for (const [price] of words.replace(/[*_~]/g, '').matchAll(PRICE)) {
      if ((price.match(NUMBERS) ?? []).some((n) => !knownNumbers.has(amount(n)))) {
        problems.add(`The price or percentage "${price}" is not in the brief or client assets.`);
      }
    }
    for (const { found, url } of addresses) {
      if (!knownUrls.has(url)) problems.add(`The web address "${found}" is not in the brief or client assets.`);
    }
    for (const found of text.match(EMAIL) ?? []) problems.add(`Email address: "${found}".`);
    for (const found of text.match(HTML) ?? []) problems.add(`HTML tag: "${found}".`);
    for (const found of placeholders) problems.add(`Placeholder: "${found}".`);
  }

  if (mostTags !== undefined) {
    const listed = (draft.hashtags ?? []).flatMap((tag) => tag.split(/[\s#,]+/).filter(Boolean)).map(flat);
    const inText = [...parts(draft.text ?? '').words.matchAll(/(?<![\p{L}\p{N}&])#(\p{N}*[\p{L}_][\p{L}\p{M}\p{N}_]*)/gu)];
    const extra = new Set(inText.map((match) => flat(match[1]!)).filter((tag) => !listed.includes(tag)));
    const count = listed.length + extra.size;
    if (count > mostTags) problems.add(`${count} hashtags; the most on ${channel} is ${mostTags}.`);
  }

  for (const { quote } of draft.facts) {
    if (!flat(quote) || !knownFlat.some((text) => text.includes(flat(quote)))) {
      problems.add(`The quote "${quote}" is not in the brief or client assets.`);
    }
  }
  return [...problems];
}
