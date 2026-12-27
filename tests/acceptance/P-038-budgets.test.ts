// P-038: commas in the two money fields and plain messages for the number fields, on both forms and both routes.
/* eslint-disable @typescript-eslint/no-explicit-any -- requests here are deliberately wrong in shape */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { fromCents, toCents } from '../../src/clients/money';
import { sql } from './P-001-helpers';
import { closeWorld, fullBrief, openTab, post, saved, submission, totals, world, type Tab, type World } from './P-003-helpers';
import { client, everyBrief, newest, send, versions } from './P-040-helpers';

const MAX = 2_147_483_647;
const AMOUNT = 'Type an amount such as 1500, 1,500 or 1500.50, up to 21,474,836.47.';
const NUMBER = 'Type a number such as 1500 or 12.5, without commas or other text.';
const WHOLE = 'Type a whole number such as 1500, without commas or other text.';
const NEGATIVE = 'Must be 0 or more.';
const TOO_LARGE = 'This amount is too large.';

const BUDGET = 'brief.budget.monthly_ads_cents';
const WORTH = 'brief.goal.value_per_result_cents';

/** Criterion 1. */
const COMMAS: [string, number][] = [['1,500', 150_000], ['1,500.5', 150_050], ['12,345.67', 1_234_567], ['1,234,567', 123_456_700]];
/** Criterion 2. */
const PLAIN: [string, number][] = [['0', 0], ['1500', 150_000], ['12.5', 1250], ['0.29', 29]];
/** Criterion 3. */
const REFUSED = [
  '1,50', '1.500,00', '1.500', '1,5000', '1500,000', '1,234567', '12,34,567', ',500', '1,,500', '1,500,', '1.5,000', '0,500', '01,500',
  '1 500', '$1,500', '1e3', 'ten',
];
const DIGITS_400 = '9'.repeat(400);
const COMMAS_400 = `1${',000'.repeat(133)}`;

let w: World;
let tab: Tab;
beforeAll(async () => {
  w = await world('p038');
  tab = await openTab(w, 'approver');
}, 500_000);
afterAll(async () => {
  await tab?.close();
  await closeWorld(w);
}, 60_000);

// ---------------------------------------------------------------- the two forms, by their labels
const LABEL = {
  budget: /^monthly ad budget/,
  worth: /^value of one/,
  current: /^current value/,
  target: /^target value/,
  list: /^email list size/,
  capacity: /^approvals the client/,
  metric: /^the one number/,
};
const SHOWN = {
  budget: 'Monthly ad budget',
  worth: 'Value of one lead, sale or booking',
  current: 'Current value',
  target: 'Target value',
  list: 'Email list size',
  capacity: 'Approvals the client can give per week',
};

let names = 0;
/** A new client form with only what is required. Returns the client's name. */
async function newForm() {
  const name = `P038 client ${(names += 1)}`;
  await tab.goto('/clients/new');
  await tab.fill(/^client name/, name);
  await tab.fill(/^website/, 'https://p038.example');
  await tab.fill(/^timezone/, 'America/Vancouver');
  await tab.fill(/^currency/, 'CAD');
  return name;
}

interface Sent {
  status: number;
  reply: { fields?: Record<string, string> };
}

/** Presses the save button and returns the reply the form got. */
async function attempt(): Promise<Sent> {
  await tab.evaluate(`(() => {
    sessionStorage.removeItem('p038');
    if (window.p038) return;
    window.p038 = true;
    const real = window.fetch;
    window.fetch = async (url, options) => {
      const response = await real(url, options);
      sessionStorage.setItem('p038', JSON.stringify({ status: response.status, reply: await response.clone().json() }));
      return response;
    };
  })()`);
  await tab.submit();
  await tab.waitFor('the reply', () => tab.evaluate<boolean>(`sessionStorage.getItem('p038') !== null`));
  return tab.evaluate<Sent>(`JSON.parse(sessionStorage.getItem('p038'))`);
}

/** The lines of the refusal shown in the form. */
async function refusal() {
  await tab.waitFor('the refusal', () =>
    tab.evaluate<boolean>(`Boolean(document.querySelector('form [role=alert]')) && !document.querySelector('form button[type=submit]:disabled')`),
  );
  return (await tab.evaluate<string>(`document.querySelector('form [role=alert]').innerText`)).split('\n').map((line) => line.trim());
}

async function savedFromNewForm(name: string) {
  const sent = await attempt();
  expect(sent.status, JSON.stringify(sent.reply)).toBe(201);
  const id = await sql(w.stack.owner, `select id from clients where name = '${name}'`);
  return (await saved(w, id)).briefs[0]!.data;
}

const openEdit = (id: string) => tab.goto(`/clients/${id}/edit`);
async function savedFromEdit(id: string) {
  const sent = await attempt();
  expect(sent.status, JSON.stringify(sent.reply)).toBe(201);
  await tab.waitFor('the client page', async () => (await tab.path()) === `/clients/${id}`);
  return (await newest(w, id)).data;
}

type Key = keyof typeof SHOWN;
/** Types the values, saves, and checks the messages, that the typed text stays and that the page is the same. */
async function refused(typed: Partial<Record<Key, string>>, messages: Partial<Record<Key, string>>) {
  const path = await tab.path();
  for (const [key, value] of Object.entries(typed)) await tab.fill(LABEL[key as Key], value);
  const sent = await attempt();
  expect(sent.status, `${JSON.stringify(typed)} ${JSON.stringify(sent.reply)}`).toBe(400);
  const shown = await refusal();
  for (const [key, message] of Object.entries(messages)) expect(shown, JSON.stringify(typed)).toContain(`${SHOWN[key as Key]}: ${message}`);
  expect(shown.join('\n')).not.toContain('Must be of type');
  for (const [key, value] of Object.entries(typed)) expect(await tab.value(LABEL[key as Key])).toBe(value);
  expect(await tab.path()).toBe(path);
}

/** Runs `tries` on the new form, then on the edit page, and checks that neither saved anything. */
async function onBothForms(tries: () => Promise<void>) {
  const { id } = await client(w);
  const before = [await totals(w), await everyBrief(w)];
  await newForm();
  await tries();
  await openEdit(id);
  await tries();
  expect([await totals(w), await everyBrief(w)]).toEqual(before);
}

// ---------------------------------------------------------------- conversion
describe('conversion to cents', () => {
  test.each(COMMAS)('criterion 1: %s is %i cents', (typed, cents) => {
    expect(toCents(typed)).toBe(cents);
  });

  test.each(PLAIN)('criterion 2: %s is still %i cents', (typed, cents) => {
    expect(toCents(typed)).toBe(cents);
  });

  test.each(REFUSED)('criterion 3: %s is returned unchanged, never guessed', (typed) => {
    expect(toCents(typed)).toBe(typed);
  });

  test('criterion 5: 400 digits, with or without commas, do not become a number', () => {
    for (const typed of [DIGITS_400, COMMAS_400]) expect(toCents(typed)).toBe(typed);
  });

  test('criterion 10: whole cents from 0 to the limit survive toCents(fromCents(cents))', () => {
    const wrong: number[] = [];
    const check = (cents: number) => {
      if (toCents(fromCents(cents)) !== cents) wrong.push(cents);
    };
    for (let cents = 0; cents <= 200_000; cents += 1) check(cents);
    for (let cents = 0; cents <= MAX; cents += 9_973) check(cents);
    for (let cents = MAX - 1_000; cents <= MAX; cents += 1) check(cents);
    expect(wrong).toEqual([]);
  });
});

// ---------------------------------------------------------------- the forms
describe('saving from the forms', () => {
  // Each field gets each value once.
  const pairs = (list: [string, number][]) => list.map((budget, index) => [...budget, ...list[(index + 1) % list.length]!] as const);

  test.each(pairs(COMMAS))(
    'criterion 1: /clients/new saves %s as %i and %s as %i',
    async (budget, budgetCents, worth, worthCents) => {
      const name = await newForm();
      await tab.fill(LABEL.budget, budget);
      await tab.fill(LABEL.worth, worth);
      const data = await savedFromNewForm(name);
      expect(data.budget.monthly_ads_cents).toBe(budgetCents);
      expect(data.goal.value_per_result_cents).toBe(worthCents);
    },
    60_000,
  );

  test.each(pairs(COMMAS))(
    'criterion 1: the edit page saves %s as %i and %s as %i',
    async (budget, budgetCents, worth, worthCents) => {
      const { id } = await client(w);
      await openEdit(id);
      await tab.fill(LABEL.budget, budget);
      await tab.fill(LABEL.worth, worth);
      const data = await savedFromEdit(id);
      expect(data.budget.monthly_ads_cents).toBe(budgetCents);
      expect(data.goal.value_per_result_cents).toBe(worthCents);
    },
    60_000,
  );

  test.each(pairs(PLAIN))(
    'criterion 2: /clients/new saves %s as %i and %s as %i',
    async (budget, budgetCents, worth, worthCents) => {
      const name = await newForm();
      await tab.fill(LABEL.budget, budget);
      await tab.fill(LABEL.worth, worth);
      const data = await savedFromNewForm(name);
      expect(data.budget.monthly_ads_cents).toBe(budgetCents);
      expect(data.goal.value_per_result_cents).toBe(worthCents);
    },
    60_000,
  );

  test('criterion 2: blank amounts stay unanswered', async () => {
    const name = await newForm();
    await tab.fill(LABEL.budget, '  ');
    const data = await savedFromNewForm(name);
    expect(data.budget).toEqual({ currency: 'CAD' });
    expect(data.goal).toBeUndefined();
  }, 60_000);

  test('criterion 5: 21,474,836.47 is saved on both forms', async () => {
    const name = await newForm();
    await tab.fill(LABEL.budget, '21,474,836.47');
    await tab.fill(LABEL.worth, '21,474,836.47');
    const data = await savedFromNewForm(name);
    expect([data.budget.monthly_ads_cents, data.goal.value_per_result_cents]).toEqual([MAX, MAX]);

    const { id } = await client(w);
    await openEdit(id);
    await tab.fill(LABEL.budget, '21,474,836.47');
    expect((await savedFromEdit(id)).budget.monthly_ads_cents).toBe(MAX);
  }, 90_000);
});

describe('refusals on the forms', () => {
  test('criteria 3 and 4: every ambiguous amount is refused with a plain message and stays typed', async () => {
    await onBothForms(async () => {
      for (const value of REFUSED) await refused({ budget: value, worth: value }, { budget: AMOUNT, worth: AMOUNT });
    });
  }, 300_000);

  test('criterion 5: 21,474,836.48 is refused as too large, with or without commas', async () => {
    await onBothForms(async () => {
      for (const value of ['21,474,836.48', '21474836.48']) {
        await refused({ budget: value, worth: value }, { budget: TOO_LARGE, worth: TOO_LARGE });
      }
    });
  }, 90_000);

  test('criterion 5: an amount of 400 digits is refused, not saved as unanswered', async () => {
    await onBothForms(async () => {
      for (const value of [DIGITS_400, COMMAS_400]) {
        await refused({ budget: value, worth: value }, {});
        const shown = await refusal();
        for (const label of [SHOWN.budget, SHOWN.worth]) expect(shown.some((line) => line.startsWith(`${label}: `))).toBe(true);
      }
    });
  }, 90_000);

  test('criterion 6: a negative amount, with or without commas, must be 0 or more', async () => {
    await onBothForms(async () => {
      for (const value of ['-1', '-1500', '-1,500', '-12,345.67', '-0.01']) {
        await refused({ budget: value, worth: value }, { budget: NEGATIVE, worth: NEGATIVE });
      }
    });
  }, 90_000);

  test('criterion 7: the number fields say what to type', async () => {
    await onBothForms(async () => {
      for (const value of ['1,500', 'ten', '$5']) {
        await refused(
          { current: value, target: value, list: value, capacity: value },
          { current: NUMBER, target: NUMBER, list: WHOLE, capacity: WHOLE },
        );
      }
      await refused({ current: '1', target: '2', list: '12.5', capacity: '12.5' }, { list: WHOLE, capacity: WHOLE });
    });
  }, 120_000);
});

// ---------------------------------------------------------------- the routes
/** A full brief with one answer replaced; `path` is as in the reply, such as brief.goal.target_value. */
function briefWith(path: string, value: unknown) {
  const brief: any = fullBrief();
  brief.channels.email_list_size = 10;
  const [, section, key] = path.split('.') as [string, string, string];
  brief[section][key] = value;
  return brief;
}

/** Sends the value to both routes, expects 400 with exactly this message for the field, and nothing saved. */
async function routesRefuse(id: string, path: string, value: unknown, message: string) {
  const brief = briefWith(path, value);
  for (const reply of [await post(w, submission({ brief })), await send(w, id, { version: 1, brief })]) {
    expect(reply.status, reply.text).toBe(400);
    expect(reply.json.fields, `${path} ${JSON.stringify(value)}`).toEqual({ [path]: message });
  }
}

describe('the routes', () => {
  let id: string;
  let before: string[];
  beforeAll(async () => {
    ({ id } = await client(w));
  });
  const snapshot = async () => [await totals(w), await everyBrief(w)];
  const unchanged = async () => {
    expect(await snapshot()).toEqual(before);
    expect(await versions(w, id)).toHaveLength(1);
  };

  test('criterion 4: each refused amount gets 400 with the message and saves nothing', async () => {
    before = await snapshot();
    for (const path of [BUDGET, WORTH]) for (const value of REFUSED) await routesRefuse(id, path, value, AMOUNT);
    await unchanged();
  }, 120_000);

  test('criterion 9: money is accepted only as whole cents', async () => {
    before = await snapshot();
    // "1e30" and "99999999999" are text, so they are not "too large": that is said only of a number.
    for (const path of [BUDGET, WORTH]) {
      for (const value of ['1,500', '1500', 10.5, '1e30', '99999999999', true]) await routesRefuse(id, path, value, AMOUNT);
      await routesRefuse(id, path, MAX + 1, TOO_LARGE);
    }
    await unchanged();
  }, 120_000);

  test.each([
    ['brief.goal.current_value', NUMBER, ['1,500', '1500', 'ten', true]],
    ['brief.goal.target_value', NUMBER, ['1,500', '1500', 'ten', true]],
    ['brief.channels.email_list_size', WHOLE, ['1,500', '1500', 'ten', 12.5, true]],
    ['brief.capacity.approvals_per_week', WHOLE, ['1,500', '1500', 'ten', 12.5, true]],
  ])('criteria 7 and 8: %s gets a plain message', async (path, message, values) => {
    before = await snapshot();
    for (const value of values) await routesRefuse(id, path, value, message);
    await unchanged();
  }, 60_000);
});

// ---------------------------------------------------------------- untouched amounts
test.each([
  [MAX, 0],
  [7, 29],
  [150_050, 123_456_700],
])(
  'criterion 10: untouched amounts %i and %i are saved exactly as they were',
  async (budgetCents, worthCents) => {
    const brief: any = fullBrief();
    brief.budget.monthly_ads_cents = budgetCents;
    brief.goal.value_per_result_cents = worthCents;
    const { id } = await client(w, { brief });
    await openEdit(id);
    await tab.fill(LABEL.metric, 'Loaves per week');
    const data = await savedFromEdit(id);
    expect(data.goal.metric).toBe('Loaves per week');
    expect([data.budget.monthly_ads_cents, data.goal.value_per_result_cents]).toEqual([budgetCents, worthCents]);
  },
  60_000,
);
