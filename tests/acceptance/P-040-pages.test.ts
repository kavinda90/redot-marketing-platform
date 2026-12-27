// P-040 criteria 1 to 3, 5 to 9 and 15: the edit page, used in a headless Chrome against the built app.
/* eslint-disable @typescript-eslint/no-explicit-any -- briefs here are built freely */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeWorld, fullBrief, minimal, openTab, page, world, type Tab, type World } from './P-003-helpers';
import { addRun, addVersion, answersOf, client, newest, save, suggest, versions } from './P-040-helpers';

let w: World;
let tab: Tab;
beforeAll(async () => {
  w = await world('p040pages');
  tab = await openTab(w, 'approver');
}, 500_000);
afterAll(async () => {
  await tab?.close();
  await closeWorld(w);
}, 60_000);

// ---------------------------------------------------------------- the edit page, by its labels
const LABEL = {
  website: /^website/,
  sell: /^what they sell/,
  industry: /^industry(?! rules)/,
  markets: /^countries and cities/,
  outcome: /^outcome wanted/,
  metric: /^the one number/,
  target: /^target value/,
  deadline: /^deadline/,
  worth: /^value of one/,
  who: /who they are/,
  offerName: /^offer 1: name/,
  offerDetails: /^offer 1: details/,
  secondOffer: /^offer 2: name/,
  secondDetails: /^offer 2: details/,
  budget: /^monthly ad budget/,
  voice: /^voice/,
  avoid: /^things to avoid/,
  languages: /languages/,
  tracking: /^conversion tracking/,
  banned: /^banned claims/,
  capacity: /^approvals the client/,
};

/** Runs in the page: the text control whose label or name matches. */
const CONTROL = `(source) => {
  const wanted = new RegExp(source, 'i');
  const found = [...document.querySelectorAll('form textarea, form select, form input:not([type=hidden]):not([type=checkbox]):not([type=radio])')]
    .find((c) => [...(c.labels ?? [])].map((l) => {
      const copy = l.cloneNode(true);
      copy.querySelectorAll('input, select, textarea, button').forEach((x) => x.remove());
      return copy.textContent.trim();
    }).concat(c.getAttribute('aria-label') ?? '', c.name).some((n) => wanted.test(n)));
  if (!found) throw new Error('no control for ' + source);
  return found;
}`;

/** Runs in the page: the button or box saying `what` that belongs to a field, and the smallest block holding both. */
const NEAR = `(label, what) => {
  const field = (${CONTROL})(label);
  const wanted = new RegExp(what, 'i');
  const says = (e) => [e.textContent, e.value, e.getAttribute('aria-label'), ...[...(e.labels ?? [])].map((l) => l.textContent)]
    .some((t) => wanted.test(t ?? ''));
  for (let block = field.parentElement; block; block = block.parentElement) {
    const all = [...block.querySelectorAll('button, input[type=button], input[type=checkbox], input[type=radio]')].filter(says);
    if (!all.length) continue;
    const after = all.find((e) => field.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
    return { control: after ?? all.at(-1), block };
  }
  throw new Error('nothing says ' + what + ' near ' + label);
}`;

const press = (label: RegExp, what: string) =>
  tab.evaluate(`(${NEAR})(${JSON.stringify(label.source)}, ${JSON.stringify(what)}).control.click()`);
const blockOf = (label: RegExp, what: string) =>
  tab.evaluate<string>(`(${NEAR})(${JSON.stringify(label.source)}, ${JSON.stringify(what)}).block.innerText`);
const tick = (value: string) => tab.evaluate(`document.querySelector('form input[type=checkbox][value="${value}"]').click()`);

const onClientPage = (id: string) => tab.waitFor('the client page', async () => (await tab.path()) === `/clients/${id}`);
const open = (id: string) => tab.goto(`/clients/${id}/edit`);
async function saveAndReturn(id: string) {
  await tab.submit();
  await onClientPage(id);
}
/** Counts what the form sends, without changing it. */
const watchRequests = () =>
  tab.evaluate(`(() => {
    const real = window.fetch;
    window.sent = [];
    window.fetch = async (url, options) => {
      const response = await real(url, options);
      window.sent.push({ url: String(url), status: response.status, reply: await response.clone().json() });
      return response;
    };
  })()`);
const lines = async () => new Set((await tab.text()).split('\n'));
/** A line that was not there before and matches. */
const newLine = (before: Set<string>, what: RegExp) =>
  tab.waitFor(`a new line matching ${what}`, async () => (await tab.text()).split('\n').some((l) => !before.has(l) && what.test(l)));

// ----------------------------------------------------------------
describe('criterion 1: opening the form', () => {
  test.each(['approver', 'owner'] as const)('criterion 1: an %s opens Edit brief from the client page', async (role) => {
    const { id } = await client(w);
    const theirs = await openTab(w, role);
    try {
      await theirs.goto(`/clients/${id}`);
      await theirs.evaluate(`[...document.querySelectorAll('a')].find((a) => /edit brief/i.test(a.textContent)).click()`);
      await theirs.waitFor('the edit page', async () => (await theirs.path()) === `/clients/${id}/edit`);
      await theirs.waitFor('the voice answer', async () => (await theirs.value(LABEL.voice)) === 'Warm');
    } finally {
      await theirs.close();
    }
  }, 60_000);

  test('criterion 1: the form holds every saved answer it has a field for', async () => {
    const brief: any = fullBrief();
    brief.business.why_customers_choose_them = ['Fresh', 'Local'];
    brief.channels = { available: ['facebook', 'blog'], past_results: 'Some likes', email_list_size: 120 };
    brief.brand.languages = ['English', 'French'];
    brief.offers.push({ name: 'Gift card', details: 'Any amount', valid_until: '2027-03-31' });
    const { id } = await client(w, { brief });
    await open(id);
    const values = await tab.evaluate<string[]>(
      `[...document.querySelectorAll('form textarea, form select, form input:not([type=checkbox]):not([type=radio])')].map((c) => c.value)`,
    );
    for (const answer of [
      'https://bakery.example', 'Sourdough bread ', 'Bakery', 'Vancouver\nBurnaby', 'Fresh\nLocal', 'sales', 'Orders per week', '40', '80',
      '2027-06-30', 'Local families', 'No fresh bread nearby', 'Weekly box', 'Three loaves', 'Gift card', 'Any amount', '2027-03-31',
      'Warm', 'Slang', 'English\nFrench', 'Some likes', '120', 'no', 'Cures anything', '3',
    ]) {
      expect(values.map((v) => v.trim()), answer).toContain(answer.trim());
    }
    expect(Number(await tab.value(LABEL.budget))).toBe(500);
    expect(Number(await tab.value(LABEL.worth))).toBe(25);
    const ticked = await tab.evaluate<string[]>(`[...document.querySelectorAll('form input[type=checkbox]:checked')].map((c) => c.value)`);
    expect(ticked).toEqual(expect.arrayContaining(['facebook', 'blog']));
    expect(ticked).not.toContain('email');
  }, 60_000);

  test('criterion 1: missing required answers are marked, and answered ones are not', async () => {
    const { id } = await client(w, { brief: { ...minimal().brief, brand: { voice: 'Warm' } } });
    await open(id);
    // The largest block around a control that holds no other text control.
    const around = (label: RegExp) =>
      tab.evaluate<string>(`(() => {
        let block = (${CONTROL})(${JSON.stringify(label.source)});
        const count = (e) => e.querySelectorAll('textarea, select, input:not([type=hidden]):not([type=checkbox]):not([type=radio])').length;
        while (block.parentElement && count(block.parentElement) <= 1) block = block.parentElement;
        return block.innerText;
      })()`);
    for (const label of [LABEL.industry, LABEL.sell, LABEL.deadline]) expect(await around(label)).toMatch(/missing|required/i);
    expect(await around(LABEL.voice)).not.toMatch(/missing|required/i);
  }, 60_000);
});

describe('criteria 2 and 3: saving from the page', () => {
  test('criterion 2: missing answers are filled in, saved as one new version and shown on the client page', async () => {
    const { id } = await client(w, { brief: minimal().brief });
    await open(id);
    const typed: [RegExp, string][] = [
      [LABEL.industry, 'SENTINELindustry'], [LABEL.markets, 'Vancouver\n\nBurnaby\n'], [LABEL.outcome, 'leads'],
      [LABEL.deadline, '2027-06-30'], [LABEL.target, '80'], [LABEL.budget, '12.5'], [LABEL.who, 'Families'],
      [LABEL.offerName, 'Box'], [LABEL.offerDetails, 'Three loaves'], [LABEL.tracking, 'no'], [LABEL.capacity, '3'],
      [LABEL.languages, 'English\nFrench'],
    ];
    for (const [label, value] of typed) await tab.fill(label, value);
    await tick('blog');
    await saveAndReturn(id);
    expect(await tab.text()).toContain('SENTINELindustry');
    const all = await versions(w, id);
    expect(all.map((v) => v.version)).toEqual([1, 2]);
    expect(answersOf(all[1]!.data)).toEqual({
      business: { website: 'https://small.example', industry: 'SENTINELindustry', markets: ['Vancouver', 'Burnaby'] },
      goal: { outcome: 'leads', deadline: '2027-06-30', target_value: 80 },
      audience: [{ who: 'Families' }],
      offers: [{ name: 'Box', details: 'Three loaves' }],
      budget: { currency: 'CAD', monthly_ads_cents: 1250 },
      brand: { languages: ['English', 'French'] },
      channels: { available: ['blog'] },
      measurement: { conversion_tracking_checked: false },
      capacity: { approvals_per_week: 3 },
    });
  }, 90_000);

  /** Answers that a form which re-reads every field would change. */
  const awkward = () => {
    const brief: any = fullBrief();
    brief.business = {
      ...brief.business,
      industry: 'Bakery\nand cafe',
      what_they_sell: 'Bread\r\n\r\nand  cakes',
      markets: ['Vancouver\nand area', 'Burnaby'],
      competitors: ['Other Bakery'],
    };
    brief.goal = { ...brief.goal, current_value: 0, target_value: 0.5, value_per_result_cents: 7 };
    brief.budget.monthly_ads_cents = 2_147_483_647;
    brief.audience = [
      { who: 'Families', problem: 'No bread', objections: ['Price\nand time'], questions_they_ask: ['Open Sunday?'] },
      { who: 'Cafes', problem: 'Supply' },
      { who: 'Offices', problem: 'Catering' },
    ];
    brief.offers = Array.from({ length: 5 }, (_, i) => ({ name: `Offer\n${i}`, details: `Details ${i}\nmore` }));
    brief.brand = { voice: 'Warm\r\nand plain', avoid: ['Slang'], examples_they_like: ['This one'] };
    brief.measurement = { conversion_tracking_checked: true, notes: 'Line one\nLine two' };
    brief.capacity = { approvals_per_week: 3, client_can_supply: ['Photos\nof bread'] };
    return brief;
  };

  test('criterion 9: saving the form with nothing changed adds no row', async () => {
    const { id } = await client(w, { brief: awkward() });
    await open(id);
    await watchRequests();
    await tab.evaluate(`window.addEventListener('pagehide', () => sessionStorage.setItem('sent', JSON.stringify(window.sent)))`);
    await tab.evaluate(`sessionStorage.removeItem('sent')`);
    await tab.submit();
    const sent = () => tab.evaluate<{ status: number; reply: unknown }[]>(`window.sent ?? JSON.parse(sessionStorage.getItem('sent') ?? '[]')`);
    await tab.waitFor('the reply', async () => (await sent()).length > 0);
    expect((await sent())[0]).toMatchObject({ status: 200, reply: { version: 1, alreadySaved: true } });
    expect(await versions(w, id)).toHaveLength(1);
  }, 90_000);

  test('criterion 3: answers nobody touched are saved exactly as they were', async () => {
    const { id, data } = await client(w, { brief: awkward() });
    await open(id);
    await tab.fill(LABEL.metric, 'Loaves per week');
    await saveAndReturn(id);
    const expected = answersOf(data);
    expected.goal.metric = 'Loaves per week';
    const next = await newest(w, id);
    expect(next.version).toBe(2);
    expect(answersOf(next.data)).toEqual(expected);
    expect(next.data.sources).toEqual(data.sources);
  }, 90_000);

  test('criterion 3: clearing an answer removes it', async () => {
    const { id, data } = await client(w);
    await open(id);
    for (const label of [LABEL.voice, LABEL.markets, LABEL.budget, LABEL.tracking, LABEL.capacity, LABEL.deadline]) {
      await tab.fill(label, '');
    }
    await tick('facebook');
    await tick('blog');
    await saveAndReturn(id);
    const expected: any = answersOf(data);
    delete expected.brand.voice;
    delete expected.business.markets;
    delete expected.budget.monthly_ads_cents;
    delete expected.measurement;
    delete expected.capacity;
    delete expected.goal.deadline;
    delete expected.channels;
    const next = await newest(w, id);
    expect(answersOf(next.data)).toEqual(expected);
    for (const path of ['brand.voice', 'business.markets', 'channels.available']) expect(next.data.sources).not.toHaveProperty([path]);
  }, 90_000);
});

test('criterion 5: the client page shows the source of each answer', async () => {
  const { id, data } = await client(w);
  await addVersion(w, id, 2, { ...data, sources: { ...data.sources, 'business.industry': 'website' } });
  for (const as of ['approver', 'viewer'] as const) {
    const { html } = await page(w, `/clients/${id}`, as);
    const draft = /<h2[^>]*>Draft brief<\/h2>([\s\S]*?)<h2/.exec(html)?.[1] ?? '';
    const answer = (name: string) =>
      draft.split(/<dt\b/).find((part) => part.replace(/<[^>]*>|^[^>]*>/g, ' ').trim().startsWith(name))?.replace(/<[^>]*>/g, ' ') ?? '';
    expect(answer('business industry')).toMatch(/website/i);
    expect(answer('business industry')).not.toMatch(/staff/i);
    expect(answer('brand voice')).toMatch(/staff/i);
    expect(answer('brand voice')).not.toMatch(/website/i);
  }
});

describe('criterion 6: suggestions', () => {
  const suggestions = {
    'business.what_they_sell': suggest('SENTINELsell'),
    'business.industry': suggest('SENTINELindustry', 'families in Vancouver'),
    'brand.languages': suggest(['SENTINELenglish', 'SENTINELfrench'], 'English and French'),
    'brand.voice': suggest('SENTINELanswered'),
  };

  test('criterion 6: each is beside its unanswered field with its quote, and nothing is filled in', async () => {
    const { id } = await client(w, { brief: { ...minimal().brief, brand: { voice: 'Warm' } } });
    await addRun(w, id, suggestions);
    await open(id);
    for (const label of [LABEL.sell, LABEL.industry, LABEL.languages]) expect(await tab.value(label)).toBe('');
    expect(await blockOf(LABEL.industry, 'use this')).toContain('SENTINELindustry');
    expect(await blockOf(LABEL.industry, 'use this')).toContain('families in Vancouver');
    expect(await blockOf(LABEL.languages, 'use this')).toContain('SENTINELfrench');
    expect(await tab.text()).not.toContain('SENTINELanswered');
    expect(await tab.evaluate(`[...document.querySelectorAll('button')].filter((b) => /use this/i.test(b.textContent)).length`)).toBe(3);
  }, 60_000);

  test('criterion 6: Use this fills the field, which can be changed; an unused suggestion is not saved', async () => {
    const { id } = await client(w, { brief: minimal().brief });
    await addRun(w, id, suggestions);
    await open(id);
    await watchRequests();
    await press(LABEL.industry, 'use this');
    await press(LABEL.languages, 'use this');
    expect(await tab.value(LABEL.industry)).toBe('SENTINELindustry');
    expect(await tab.value(LABEL.languages)).toBe('SENTINELenglish\nSENTINELfrench');
    expect(await tab.value(LABEL.sell)).toBe('');
    // Pressing sends nothing.
    expect(await tab.evaluate('window.sent.length')).toBe(0);
    await press(LABEL.voice, 'use this');
    await tab.fill(LABEL.voice, 'SENTINELanswered, but calmer');
    await saveAndReturn(id);
    const next = await newest(w, id);
    expect(next.data.business).toEqual({ website: 'https://small.example', industry: 'SENTINELindustry' });
    expect(next.data.brand).toEqual({ languages: ['SENTINELenglish', 'SENTINELfrench'], voice: 'SENTINELanswered, but calmer' });
    expect(next.data.sources).toMatchObject({ 'business.industry': 'website', 'brand.languages': 'website', 'brand.voice': 'staff' });
  }, 60_000);
});

describe('criterion 7: choosing None', () => {
  test('criterion 7: None is saved as [], stays chosen, and saving again changes nothing', async () => {
    const brief: any = fullBrief();
    delete brief.brand.avoid;
    delete brief.rules.banned_claims;
    const { id } = await client(w, { brief });
    await open(id);
    await press(LABEL.avoid, 'none');
    await press(LABEL.banned, 'none');
    await saveAndReturn(id);
    const second = await newest(w, id);
    expect(second.data.brand.avoid).toEqual([]);
    expect(second.data.rules.banned_claims).toEqual([]);
    expect(await tab.text()).toMatch(/nothing is missing/i);

    await open(id);
    await tab.fill(LABEL.metric, 'Loaves');
    await saveAndReturn(id);
    const third = await newest(w, id);
    expect(third.version).toBe(3);
    expect(third.data.brand.avoid).toEqual([]);
    expect(third.data.rules.banned_claims).toEqual([]);
  }, 90_000);

  test.each([['things to avoid', LABEL.avoid], ['banned claims', LABEL.banned]])(
    'criterion 7: None with text in %s shows a message and sends nothing',
    async (_what, label) => {
      const { id } = await client(w, { brief: minimal().brief });
      await open(id);
      await watchRequests();
      const before = await lines();
      await tab.fill(label, 'SENTINELtext');
      await press(label, 'none');
      await tab.submit();
      await newLine(before, /none|avoid|banned/i);
      expect(await tab.evaluate('window.sent.length')).toBe(0);
      expect(await tab.path()).toBe(`/clients/${id}/edit`);
      expect(await versions(w, id)).toHaveLength(1);
    },
    60_000,
  );
});

test('criterion 8: a stale save says the brief changed, keeps what was typed and links to the newest version', async () => {
  const { id, data } = await client(w);
  await open(id);
  await tab.fill(LABEL.voice, 'Typed by me');
  const theirs = answersOf(data);
  theirs.goal.metric = 'Saved by them';
  await save(w, id, 1, theirs, { as: 'owner' });
  const links = () => tab.evaluate<number>(`[...document.querySelectorAll('a[href="/clients/${id}"], a[href="/clients/${id}/edit"]')].length`);
  const linked = await links();
  const before = await lines();
  await tab.submit();
  await newLine(before, /changed/i);
  expect(await tab.path()).toBe(`/clients/${id}/edit`);
  expect(await tab.value(LABEL.voice)).toBe('Typed by me');
  expect(await links()).toBeGreaterThan(linked);
  expect(await versions(w, id)).toHaveLength(2);
}, 60_000);

test('criterion 2: after a refusal, the message is shown and what was typed stays', async () => {
  const { id } = await client(w);
  await open(id);
  await tab.fill(LABEL.website, 'ftp://kept.example');
  await tab.fill(LABEL.voice, 'Kept voice');
  const before = await lines();
  await tab.submit();
  await newLine(before, /web ?(site|address)|https?\b/i);
  expect(await tab.value(LABEL.website)).toBe('ftp://kept.example');
  expect(await tab.value(LABEL.voice)).toBe('Kept voice');
  expect(await versions(w, id)).toHaveLength(1);
}, 60_000);

test('criterion 15: HTML in answers, suggestions and quotes is shown as plain text', async () => {
  const evil = (where: string) => `</textarea><img src=x onerror="window.pwned=1">${where}<script>window.pwned=1</script>`;
  const brief: any = fullBrief();
  delete brief.business.industry;
  brief.brand.voice = evil('voice');
  const { id } = await client(w, { brief });
  await addRun(w, id, { 'business.industry': suggest(evil('value'), evil('quote')) }, evil('quote'));
  await open(id);
  expect(await tab.value(LABEL.voice)).toBe(evil('voice'));
  for (const where of ['value', 'quote']) expect(await tab.text()).toContain(evil(where));
  for (const path of [`/clients/${id}/edit`, `/clients/${id}`]) {
    await tab.goto(path);
    expect(await tab.evaluate('window.pwned ?? null')).toBeNull();
    expect(await tab.evaluate(`document.querySelectorAll('img[onerror]').length`)).toBe(0);
  }
}, 60_000);
