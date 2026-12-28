// P-050 criteria 3 to 7 and 14: the two long client forms, used in a headless Chrome against the built app.
/* eslint-disable @typescript-eslint/no-explicit-any -- briefs here are built freely */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeWorld, create, fullBrief, minimal, world, type World } from './P-003-helpers';
import { client, versions } from './P-040-helpers';
import { openBrowser, type Browser } from './P-049-helpers';
import { SAVE, field, fill, press, replies, required, save, sent, summary, valueOf, visit } from './P-050-helpers';

let w: World;
let b: Browser;
beforeAll(async () => {
  w = await world('p050forms');
  b = await openBrowser(w);
}, 500_000);
afterAll(async () => {
  await b?.close();
  await closeWorld(w);
}, 60_000);

const FORMS = ['new', 'edit'] as const;
type Form = (typeof FORMS)[number];

async function open(form: Form) {
  if (form === 'new') {
    await visit(b, '/clients/new');
    await required(b);
    return '';
  }
  const { id } = await client(w);
  await visit(b, `/clients/${id}/edit`);
  return id;
}

/** The website input is named differently on the two forms. */
const website = (form: Form) => (form === 'new' ? 'website' : 'business.website');

/** Help text that may stand between an input and its message. */
const HELP = [
  'One per line.',
  "In the client's currency, such as 1500 or 1,500.50.",
  'Start with http:// or https://.',
  'Put a line holding only --- between posts.',
];
const onlyHelp = (between: string) => HELP.reduce((text, help) => text.replaceAll(help, ''), between).trim();

/** The input is marked wrong and each message follows it, with at most help text between. */
async function wrong(name: string, ...messages: string[]) {
  const got = await field(b, name, ...messages);
  expect(got.invalid, `aria-invalid of ${name}`).toBe('true');
  got.messages.forEach((found, index) => {
    expect(found, `${name}: "${messages[index]}" in aria-describedby and shown`).not.toBeNull();
    expect(found!.after, `${name}: the message follows the input`).toBe(true);
    if (messages.length === 1) expect(onlyHelp(found!.between), `${name}: directly after`).toBe('');
  });
}

/** Every control of the form that is marked wrong, by name. */
const invalid = () =>
  b.evaluate<string[]>(
    `[...document.querySelectorAll('main form [aria-invalid]:not([aria-invalid=false])')].map((c) => c.getAttribute('name'))`,
  );

/** The texts any control not in `except` is described by. */
const describedElsewhere = (except: string[]) =>
  b.evaluate<string>(`[...document.querySelectorAll('main form [aria-describedby]')]
    .filter((c) => !${JSON.stringify(except)}.includes(c.getAttribute('name')))
    .flatMap((c) => c.getAttribute('aria-describedby').split(/\\s+/))
    .map((id) => document.getElementById(id)?.textContent ?? '').join('\\n')`);

const refusal = (fields: Record<string, string>) => ({ status: 400, body: { message: 'Nothing was saved. Check these fields.', fields } });

/** Whether the focus is on the summary, or on the notice around it. */
const onSummary = () =>
  b.evaluate<boolean>(`(() => {
    const at = document.activeElement;
    const alert = document.querySelector('main form [role=alert]');
    return Boolean(alert) && at !== document.body && !at.querySelector('button[type=submit], input, textarea') && (at === alert || at.contains(alert) || alert.contains(at) && at.tagName !== 'A');
  })()`);

/** The link in the summary line starting with `start`, or null. */
const lineLink = (start: string) =>
  `[...document.querySelectorAll('main form [role=alert] a[href^="#"]')].find((a) => (a.closest('li') ?? a).innerText.trim().startsWith(${JSON.stringify(start)}))`;

const focused = () => b.evaluate<string | null>(`document.activeElement.getAttribute('name')`);

// ---------------------------------------------------------------- criteria 3 and 4
const KINDS: [kind: string, path: string, name: string, label: string][] = [
  ['text', 'brief.business.industry', 'business.industry', 'Industry'],
  ['list', 'brief.brand.avoid', 'brand.avoid', 'Things to avoid'],
  ['select', 'brief.goal.outcome', 'goal.outcome', 'Outcome wanted'],
  ['money', 'brief.budget.monthly_ads_cents', 'budget.monthly_ads_cents', 'Monthly ad budget'],
  ['date', 'brief.goal.deadline', 'goal.deadline', 'Deadline'],
  ['list item', 'brief.business.markets.3', 'business.markets', 'Countries and cities served'],
];

describe.each(FORMS)('criteria 3 and 4: a refused save on the %s form', (form) => {
  test('criteria 3 and 4: each kind of field shows its message after its input and in the summary, others are unmarked', async () => {
    await open(form);
    const fields = Object.fromEntries(KINDS.map(([kind, path]) => [path, `SENTINEL ${kind} is wrong.`]));
    await replies(b, refusal(fields));
    await save(b);
    for (const [kind, , name] of KINDS) await wrong(name, `SENTINEL ${kind} is wrong.`);
    expect((await invalid()).sort()).toEqual(KINDS.map((k) => k[2]).sort());
    expect(await describedElsewhere(KINDS.map((k) => k[2]))).not.toContain('SENTINEL');
    const lines = await summary(b);
    for (const [kind, , , label] of KINDS) expect(lines).toContain(`${label}: SENTINEL ${kind} is wrong.`);
    expect(await b.evaluate(`document.querySelectorAll('main form [role=alert]').length`)).toBe(1);
    expect(
      await b.evaluate(`Boolean(document.querySelector('main form [role=alert]').compareDocumentPosition(${SAVE}) & Node.DOCUMENT_POSITION_FOLLOWING)`),
      'the summary is above the save button',
    ).toBe(true);
  }, 90_000);

  test('criterion 3: a corrected field loses its message after the next save attempt', async () => {
    await open(form);
    await replies(
      b,
      refusal({ 'brief.business.industry': 'SENTINELfirst.', 'brief.brand.voice': 'SENTINELsecond.' }),
      refusal({ 'brief.brand.voice': 'SENTINELsecond.' }),
      'lost',
    );
    await save(b);
    await wrong('business.industry', 'SENTINELfirst.');
    await fill(b, 'business.industry', 'Corrected');
    await save(b);
    await wrong('brand.voice', 'SENTINELsecond.');
    expect(await invalid()).toEqual(['brand.voice']);
    expect((await field(b, 'business.industry')).described.join()).not.toContain('SENTINELfirst');
    expect(await b.evaluate(`document.querySelector('main').innerText`)).not.toContain('SENTINELfirst');
    await save(b);
    expect(await invalid()).toEqual([]);
    expect(await b.evaluate(`document.querySelector('main').innerText`)).not.toContain('SENTINELsecond');
  }, 90_000);

  test('criterion 4: a message with no field on the form shows in the summary only', async () => {
    await open(form);
    await replies(b, refusal({ version: 'SENTINELnofield.', 'brief.business.competitors': 'SENTINELother.' }));
    await save(b);
    const shown = (await summary(b)).join('\n');
    for (const message of ['SENTINELnofield.', 'SENTINELother.']) {
      expect(shown).toContain(message);
      expect(await b.evaluate(`document.querySelector('main').innerText.split(${JSON.stringify(message)}).length - 1`)).toBe(1);
    }
    expect(await invalid()).toEqual([]);
    expect(await b.evaluate(`document.querySelectorAll('main form [role=alert] a[href^="#"]').length`)).toBe(0);
  }, 90_000);

  test("criteria 3 and 4: the app's own refusals reach their fields", async () => {
    await open(form);
    await fill(b, website(form), 'ftp://kept.example');
    await fill(b, 'budget.monthly_ads_cents', 'ten');
    await fill(b, 'business.markets', `One\nTwo\nThree\n${'x'.repeat(5_001)}`);
    await save(b);
    await wrong(website(form), 'Enter a web address starting with http:// or https://');
    await wrong('budget.monthly_ads_cents', 'Type an amount such as 1500');
    await wrong('business.markets', 'Must be at most 5000 characters.');
    expect((await summary(b)).join('\n')).toContain('Countries and cities served: Must be at most 5000 characters.');
  }, 90_000);
});

test('criteria 3 and 4: on the new client form timezone, currency and past posts show their messages too', async () => {
  await visit(b, '/clients/new');
  await fill(b, 'name', 'P050 posts');
  await fill(b, 'website', 'https://p050.example');
  await fill(b, 'pastPosts', 'x'.repeat(20_001));
  await save(b);
  await wrong('timezone', 'Choose a timezone from the list.');
  await wrong('currency', 'Choose a currency from the list.');
  // The server names this pastPosts.0.
  await wrong('pastPosts', 'Must be at most 20000 characters.');
  const lines = await summary(b);
  expect(lines).toContain('Timezone: Choose a timezone from the list.');
  expect(lines).toContain('Currency: Choose a currency from the list.');
  expect(lines.some((line) => /^Past posts.*: Must be at most 20000 characters\.$/.test(line))).toBe(true);
}, 90_000);

test('criteria 3 and 4: two wrong items of one list both show at the field', async () => {
  await open('new');
  await replies(b, refusal({ 'brief.business.markets.0': 'SENTINELzero.', 'brief.business.markets.2': 'SENTINELtwo.' }));
  await save(b);
  await wrong('business.markets', 'SENTINELzero.', 'SENTINELtwo.');
}, 60_000);

// ---------------------------------------------------------------- criterion 5
const FAILURES = [
  ['a refusal', refusal({ 'brief.brand.voice': 'SENTINELvoice.' }), 'Nothing was saved. Check these fields.'],
  ['a lost reply', 'lost', 'No reply came, so this may not have been saved. It is safe to send it again.'],
] as const;

async function failsAndKeeps(reply: Parameters<typeof replies>[1], message: string) {
  await fill(b, 'brand.voice', 'SENTINEL typed voice');
  await fill(b, 'business.markets', 'Vancouver\nBurnaby');
  await fill(b, 'goal.deadline', '2027-06-30');
  await replies(b, reply, reply);
  for (const attempt of [1, 2]) {
    await b.evaluate(`document.querySelector('main form [name="brand.voice"]').focus()`);
    await save(b);
    await b.waitFor('focus on the summary', onSummary);
    expect((await summary(b)).join(' ')).toContain(message);
    expect(await valueOf(b, 'brand.voice')).toBe('SENTINEL typed voice');
    expect(await valueOf(b, 'business.markets')).toBe('Vancouver\nBurnaby');
    expect(await valueOf(b, 'goal.deadline')).toBe('2027-06-30');
    expect(await b.evaluate(`(${SAVE}).disabled`)).toBe(false);
    expect(await sent(b)).toBe(attempt);
  }
}

describe.each(FORMS)('criterion 5: the %s form', (form) => {
  test.each(FAILURES)('criterion 5: after %s focus is on the summary, everything typed stays and the button works', async (_what, reply, message) => {
    await open(form);
    await failsAndKeeps(reply, message);
  }, 90_000);

  test('criterion 5: while sending, the button is disabled, says Saving… and sends only once', async () => {
    await open(form);
    const label = await b.evaluate<string>(`(${SAVE}).textContent.trim()`);
    await replies(b, 'hang');
    await press(b);
    await b.waitFor('Saving…', () => b.evaluate<boolean>(`(${SAVE}).textContent.trim() === 'Saving…'`));
    expect(await b.evaluate(`(${SAVE}).disabled`)).toBe(true);
    await b.evaluate(`(${SAVE}).click()`);
    expect(await sent(b)).toBe(1);
    await b.evaluate('window.p050.release()');
    await b.waitFor('the button to work again', () => b.evaluate<boolean>(`!(${SAVE}).disabled`));
    expect(await b.evaluate(`(${SAVE}).textContent.trim()`)).toBe(label);
  }, 60_000);

  test('criterion 5: each summary line about a field links to it, and following it focuses the input', async () => {
    await open(form);
    const lines: [path: string, name: string, label: string][] = [
      ['brief.business.website', website(form), 'Website'],
      ['brief.goal.outcome', 'goal.outcome', 'Outcome wanted'],
      ['brief.goal.deadline', 'goal.deadline', 'Deadline'],
      ['brief.business.markets.3', 'business.markets', 'Countries and cities served'],
      ['brief.budget.monthly_ads_cents', 'budget.monthly_ads_cents', 'Monthly ad budget'],
      ...(form === 'new' ? [['pastPosts.0', 'pastPosts', 'Past posts'], ['timezone', 'timezone', 'Timezone'], ['name', 'name', 'Client name']] as [string, string, string][] : []),
    ];
    await replies(b, refusal(Object.fromEntries(lines.map(([path]) => [path, 'SENTINELwrong.']))));
    await save(b);
    for (const [, name, label] of lines) {
      expect(await b.evaluate(`Boolean(${lineLink(label)})`), `a link for ${label}`).toBe(true);
      await b.evaluate(`(${lineLink(label)}).focus()`);
      await b.press('Enter');
      await b.waitFor(`focus on ${name}`, async () => (await focused()) === name);
    }
  }, 90_000);
});

test('criterion 5: an "already saved" reply focuses the summary, keeps what was typed and offers the client', async () => {
  const { id } = await client(w);
  await open('new');
  await failsAndKeeps({ status: 200, body: { id, alreadySaved: true } }, 'This was already saved. Check the details: later changes were not saved.');
  expect(await b.evaluate(`document.querySelector('main form a[href="/clients/${id}"]').textContent.trim()`)).toBe('Open the client');
  expect(await valueOf(b, 'name')).toBe('P050 client');
}, 60_000);

// ---------------------------------------------------------------- criterion 6
test.each([
  ['things to avoid', 'brand.avoid', 'Things to avoid'],
  ['banned claims', 'rules.banned_claims', 'Banned claims'],
])('criterion 6: None with text in %s shows its message at the field and sends nothing', async (_what, name, label) => {
  const { id } = await client(w, { brief: minimal().brief });
  await visit(b, `/clients/${id}/edit`);
  await fill(b, name, 'SENTINELtext');
  await b.evaluate(`document.querySelector('main form input[type=checkbox][name="none:${name}"]').click()`);
  await replies(b);
  await press(b);
  await b.waitFor('the summary', () => b.evaluate<boolean>(`Boolean(document.querySelector('main form [role=alert]'))`));
  await wrong(name, 'Remove the text or untick None.');
  expect(await invalid()).toEqual([name]);
  const shown = (await summary(b)).join('\n');
  expect(shown.toLowerCase()).toContain(`${label.toLowerCase()}: remove the text or untick none.`);
  expect(shown).toContain('Nothing was sent.');
  expect(await sent(b)).toBe(0);
  expect(await valueOf(b, name)).toBe('SENTINELtext');
  await b.waitFor('focus on the summary', onSummary);
  expect(await versions(w, id)).toHaveLength(1);

  // Unticked, the next attempt sends and the message goes.
  await b.evaluate(`document.querySelector('main form input[type=checkbox][name="none:${name}"]').click()`);
  await replies(b, 'lost');
  await save(b);
  expect(await sent(b)).toBe(1);
  expect(await invalid()).toEqual([]);
  expect(await b.evaluate(`document.querySelector('main').innerText`)).not.toContain('Remove the text or untick None.');
}, 90_000);

// ---------------------------------------------------------------- criterion 7
const TITLES = ['Business', 'Goal', 'Audience', 'Offers', 'Budget', 'Brand', 'Channels', 'Measurement and rules', 'Capacity'];

/** The links of the "Sections of this form" nav: their text, the text of their row and where they lead. */
const sectionLinks = () =>
  b.evaluate<{ text: string; row: string; heading: string; beforeInputs: boolean }[]>(`(() => {
    const nav = [...document.querySelectorAll('main nav')].find((n) =>
      (n.getAttribute('aria-label') ?? document.getElementById(n.getAttribute('aria-labelledby'))?.textContent ?? '').trim() === 'Sections of this form');
    if (!nav) throw new Error('no nav named Sections of this form');
    const first = document.querySelector('main form input:not([type=hidden]), main form textarea, main form select');
    return [...nav.querySelectorAll('a')].map((a) => {
      let row = a;
      while (row.parentElement !== nav && row.parentElement.querySelectorAll('a').length === 1) row = row.parentElement;
      const target = document.getElementById(a.getAttribute('href').slice(1));
      return {
        text: a.innerText.trim(),
        row: row.innerText.replace(/\\s+/g, ' ').trim(),
        heading: (target?.matches('h2') ? target : target?.querySelector('h2'))?.textContent.trim() ?? '',
        beforeInputs: Boolean(a.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    });
  })()`);

async function followsEach(titles: string[]) {
  const links = await sectionLinks();
  expect(links.map((l) => l.heading)).toEqual(titles);
  links.forEach((link, index) => {
    expect(link.text).toContain(titles[index]);
    expect(link.beforeInputs, `${link.text} comes before the first input`).toBe(true);
  });
  for (let index = 0; index < titles.length; index += 1) {
    await b.evaluate(`[...document.querySelectorAll('main nav a[href^="#"]')][${index}].click()`);
    await b.waitFor(`${titles[index]} to be on screen`, () =>
      b.evaluate<boolean>(`(() => {
        const box = [...document.querySelectorAll('main h2')].find((h) => h.textContent.trim() === ${JSON.stringify(titles[index])}).getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      })()`),
    );
  }
  return links;
}

test.each([1360, 360])('criterion 7: at %i px the new client form starts with links to its sections', async (width) => {
  await visit(b, '/clients/new', 'approver', width);
  await followsEach(['Client', ...TITLES, 'Examples of their posts']);
}, 90_000);

/** The missing answers the client page lists, counted by section, and its progress words. */
async function clientPage(id: string) {
  await visit(b, `/clients/${id}`);
  return b.evaluate<{ words: string; sections: string[] }>(`({
    words: /\\d+ of \\d+ answered/.exec(document.querySelector('main').innerText)[0],
    sections: [...document.querySelectorAll('main .todo-column li .small')].map((s) => s.textContent.trim()),
  })`);
}

/** The colour behind the progress words. */
const panelColour = () =>
  b.evaluate<string>(`(() => {
    let e = document.querySelector('main progress');
    while (getComputedStyle(e).backgroundColor === 'rgba(0, 0, 0, 0)' || e.tagName === 'PROGRESS') e = e.parentElement;
    return getComputedStyle(e).backgroundColor;
  })()`);

test('criterion 7: the edit page shows the same count as the client page and what each section is missing', async () => {
  const brief: any = minimal().brief;
  brief.audience = [{ who: 'Families' }, { who: 'Cafes' }, { problem: 'Catering' }];
  brief.offers = [{ name: 'One' }, {}, {}, { details: 'Four' }, { name: 'Five' }];
  const { id } = await client(w, { brief });
  const theirs = await clientPage(id);
  expect(theirs.sections.length).toBeGreaterThan(5);

  await visit(b, `/clients/${id}/edit`);
  const text = await b.evaluate<string>(`document.querySelector('main').innerText`);
  expect(text).toContain('Missing required answers');
  expect(text).toContain(theirs.words);
  const [answered, total] = theirs.words.match(/\d+/g)!.map(Number);
  expect(await b.progressBars()).toEqual([expect.objectContaining({ value: answered, max: total })]);
  expect(await panelColour()).toBe('rgb(253, 236, 236)');
  expect(text).not.toContain('Nothing is missing.');
  const links = await followsEach(TITLES);
  links.forEach((link, index) => {
    const count = theirs.sections.filter((s) => s === TITLES[index]).length;
    expect(link.row, TITLES[index]).toContain(count ? `${count} missing` : 'none missing');
  });
}, 90_000);

test('criterion 7: with nothing missing the panel is white and says so', async () => {
  const made = await create(w);
  const theirs = await clientPage(made.id);
  await visit(b, `/clients/${made.id}/edit`);
  const text = await b.evaluate<string>(`document.querySelector('main').innerText`);
  expect(text).toContain(theirs.words);
  expect(text).toContain('Nothing is missing.');
  expect(await panelColour()).toBe('rgb(255, 255, 255)');
  await followsEach(TITLES);
}, 60_000);

// ---------------------------------------------------------------- criterion 14
// The rest of criterion 14 is the other test files passing unchanged.
test.each(FORMS)('criterion 14: the %s form keeps its labels and button words', async (form) => {
  const brief: any = fullBrief();
  delete brief.brand.voice;
  const { id } = await client(w, { brief });
  await visit(b, form === 'new' ? '/clients/new' : `/clients/${id}/edit`);
  const labels = await b.evaluate<Record<string, string>>(`Object.fromEntries(
    [...document.querySelectorAll('main form [name]')].filter((c) => c.labels?.length).map((c) => [c.name, c.labels[0].textContent.trim()]))`);
  for (const [name, start] of [[website(form), 'Website'], ['brand.voice', 'Voice'], ['brand.avoid', 'Things to avoid'], ['budget.monthly_ads_cents', 'Monthly ad budget']] as const) {
    expect(labels[name]?.startsWith(start), `${name}: ${labels[name]}`).toBe(true);
  }
  expect(await b.evaluate(`(${SAVE}).textContent.trim()`)).toBe(form === 'new' ? 'Save draft' : 'Save brief');
}, 60_000);
