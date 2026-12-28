// P-049 criteria 1 to 11: the Workbench menu, client list and client page, read over HTTP and used in a headless Chrome.
// Criterion 12 is the rest of the test suite.
/* eslint-disable @typescript-eslint/no-explicit-any -- briefs here are built freely */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import { closeWorld, create, fullBrief, minimal, page, submission, world, type World } from './P-003-helpers';
import { addRun, addVersion, confirm, suggest } from './P-040-helpers';
import { openBrowser, type Browser } from './P-049-helpers';

let w: World;
let b: Browser;
beforeAll(async () => {
  w = await world('p049');
  b = await openBrowser(w);
}, 500_000);
afterAll(async () => {
  await b?.close();
  await closeWorld(w);
}, 60_000);

const ROLES = ['owner', 'approver', 'viewer'] as const;
type Role = (typeof ROLES)[number];

async function visit(path: string, role: Role | null = 'approver', width = 1360) {
  await b.as(role);
  await b.width(width);
  await b.goto(path);
}

async function make(over: Parameters<typeof submission>[0] = {}) {
  return (await create(w, submission(over))).id;
}

/** A client whose newest draft is exactly `edit` applied to its first one. */
async function draft(edit: (data: any) => void) {
  const made = await create(w);
  const data = structuredClone(made.briefs[0]!.data) as any;
  edit(data);
  await addVersion(w, made.id, 2, data);
  return made.id;
}

/** Runs in the page: the menu's links and buttons, which are all those outside <main>, without the skip link. */
const MENU = `[...document.querySelectorAll('a[href], button')].filter((e) => !e.closest('main') && !(e.getAttribute('href') ?? '').startsWith('#'))`;
const SHOWN = `((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden')`;

const menu = () =>
  b.evaluate<{ links: { href: string; text: string; current: boolean; shown: boolean }[]; words: string; signOut: boolean; logo: string }>(`(() => {
    const all = ${MENU};
    const outside = document.body.cloneNode(true);
    outside.querySelectorAll('main, script, style').forEach((e) => e.remove());
    const logo = [...document.images].find((i) => !i.closest('main') && i.getAttribute('src').includes('redot-logo-white'));
    return {
      links: all.filter((e) => e.tagName === 'A').map((e) => ({
        href: e.getAttribute('href'),
        text: (e.textContent || e.querySelector('img')?.alt || '').trim(),
        current: Boolean(e.getAttribute('aria-current')) && e.getAttribute('aria-current') !== 'false',
        shown: ${SHOWN}(e),
      })),
      words: outside.textContent,
      signOut: all.some((e) => e.tagName === 'BUTTON' && e.textContent.trim() === 'Sign out' && e.form?.getAttribute('action') === '/auth/sign-out'),
      logo: logo && logo.complete && logo.naturalWidth > 0 ? logo.alt : '',
    };
  })()`);

/** Presses Tab until focus leaves the page or comes round again, and says what was focused on the way. */
interface Stop { index: number; text: string; href: string; inMain: boolean; outlined: boolean; onScreen: boolean }
async function tabThrough(limit = 80) {
  const stops: Stop[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < limit; i += 1) {
    await b.press('Tab');
    const stop = await b.evaluate<Stop | null>(`(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      const style = getComputedStyle(e);
      const box = e.getBoundingClientRect();
      return {
        index: [...document.querySelectorAll('*')].indexOf(e),
        text: e.textContent.trim() || e.querySelector('img')?.alt || '',
        href: e.getAttribute('href') ?? '',
        inMain: Boolean(e.closest('main')),
        outlined: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
        onScreen: box.width > 1 && box.height > 1 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight,
      };
    })()`);
    if (!stop || seen.has(stop.index)) break;
    seen.add(stop.index);
    stops.push(stop);
  }
  return stops;
}

/** Runs in the page: the first piece of text inside an element. */
const FIRST = `((e) => {
  const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) if (node.data.trim()) return node.data.trim();
  return '';
})`;
/** Runs in the page: whether the element comes before the "Draft brief" heading, that is, in what needs doing. */
const BEFORE_DRAFT = `((e) => {
  const heading = [...document.querySelectorAll('main h2')].find((h) => h.textContent.trim() === 'Draft brief');
  return Boolean(e.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING);
})`;

const missingItems = () =>
  b.evaluate<{ name: string; text: string }[]>(
    `[...document.querySelectorAll('main li')].filter(${BEFORE_DRAFT}).map((li) => ({ name: ${FIRST}(li), text: li.innerText }))`,
  );
const recordNames = () =>
  b.evaluate<string[]>(`[...document.querySelectorAll('main dt')].filter((e) => !${BEFORE_DRAFT}(e)).map(${FIRST})`);
const mainText = () => b.evaluate<string>(`document.querySelector('main').innerText`);

// ---------------------------------------------------------------- criterion 7: first, while there are no clients
describe('criterion 7: the client list', () => {
  test.each(ROLES)('criterion 7: with no clients an %s is told so, and what to do next only if they may', async (role) => {
    await visit('/clients', role);
    const text = await mainText();
    expect(text).toContain('No clients yet.');
    if (role === 'viewer') expect(text).not.toMatch(/submit a client/i);
    else expect(text).toContain('Submit a client to start their brief.');
  }, 60_000);

  test('criterion 7: each client shows its name, linked, then its status', async () => {
    const id = await make({ name: 'Listed Bakery' });
    const ended = await make({ name: 'Ended Florist' });
    await sql(w.stack.owner, `update clients set status = 'ended' where id = '${ended}'`);
    await visit('/clients');
    const rows = await b.evaluate<{ href: string; name: string; text: string }[]>(
      `[...document.querySelectorAll('main li')].map((li) => ({ href: li.querySelector('a')?.getAttribute('href'), name: li.querySelector('a')?.textContent, text: li.textContent }))`,
    );
    for (const [name, client, status] of [['Listed Bakery', id, 'onboarding'], ['Ended Florist', ended, 'ended']] as const) {
      const row = rows.find((r) => r.name === name);
      expect(row?.href).toBe(`/clients/${client}`);
      expect(row!.text.slice(name.length)).toMatch(new RegExp(`^\\W*${status}`, 'i'));
    }
    expect(await mainText()).not.toContain('No clients yet.');
  }, 60_000);
});

// ---------------------------------------------------------------- criterion 1
describe('criterion 1: the menu on signed-in pages', () => {
  let id = '';
  beforeAll(async () => {
    id = await make();
  });
  const PAGES = [
    ['/', '/', ROLES],
    ['/clients', '/clients', ROLES],
    ['/clients/new', '/clients', ['owner', 'approver']],
    ['/clients/:id', '/clients', ROLES],
    ['/clients/:id/edit', '/clients', ['owner', 'approver']],
    ['/staff', '/staff', ['owner']],
  ] as const;

  test.each(PAGES)('criterion 1: %s has the logo, the screens of the role, name, role and Sign out', async (path, current, roles) => {
    for (const role of roles as readonly Role[]) {
      await visit(path.replace(':id', id), role);
      const got = await menu();
      expect(got.logo, role).toBe('Redot home');
      expect(got.links.map((l) => l.href).sort(), role).toEqual(role === 'owner' ? ['/', '/clients', '/staff'] : ['/', '/clients']);
      expect(got.links.find((l) => l.href === '/clients')!.text).toBe('Clients');
      if (role === 'owner') expect(got.links.find((l) => l.href === '/staff')!.text).toBe('Staff');
      expect(got.links.filter((l) => l.current).map((l) => l.href), `current for ${role}`).toEqual([current]);
      expect(got.words).toContain(w.staff[role].person.name);
      expect(got.words.replace(w.staff[role].person.name, '')).toMatch(new RegExp(role, 'i'));
      expect(got.signOut, 'Sign out').toBe(true);
    }
  }, 90_000);
});

// ---------------------------------------------------------------- criterion 2
describe('criterion 2: no menu when signed out, and refusals as before', () => {
  test.each(['/sign-in', '/health'])('criterion 2: %s has no menu, even with a session', async (path) => {
    for (const role of [null, 'owner'] as const) {
      const got = await page(w, path, role);
      expect(got.status).toBe(200);
      expect(got.html).not.toContain('redot-logo-white');
      expect(got.html).not.toContain('/auth/sign-out');
      expect(got.html).not.toContain('href="/clients"');
      expect(got.html).not.toContain(w.staff.owner.person.name);
    }
  });

  test('criterion 2: signed out and refused requests redirect, with no name in the reply', async () => {
    const id = await make({ name: 'Secretname Bakery' });
    const names = [...ROLES.map((r) => w.staff[r].person.name), 'Secretname'];
    for (const path of ['/', '/clients', '/clients/new', `/clients/${id}`, `/clients/${id}/edit`, '/staff']) {
      const got = await page(w, path, null);
      expect([got.status, got.location], path).toEqual([307, '/sign-in']);
      for (const name of names) expect(got.html, path).not.toContain(name);
    }
    for (const path of ['/clients/new', `/clients/${id}/edit`, '/staff']) {
      const got = await page(w, path, 'viewer');
      expect([got.status, got.location], path).toEqual([307, '/?message=forbidden']);
      for (const name of names) expect(got.html, path).not.toContain(name);
    }
  });

  test('criterion 2: an unknown client is still a 404', async () => {
    for (const id of [randomUUID(), 'not-a-uuid']) expect((await page(w, `/clients/${id}`)).status).toBe(404);
  });
});

// ---------------------------------------------------------------- criterion 3
describe('criterion 3: the menu on a narrow screen', () => {
  const button = () =>
    b.evaluate<{ shown: boolean; expanded: string | null } | null>(`(() => {
      const e = ${MENU}.find((x) => x.tagName === 'BUTTON' && x.textContent.trim() === 'Menu');
      return e ? { shown: ${SHOWN}(e), expanded: e.getAttribute('aria-expanded') } : null;
    })()`);
  const focusButton = () => b.evaluate(`${MENU}.find((x) => x.tagName === 'BUTTON' && x.textContent.trim() === 'Menu').focus()`);
  const boxes = () =>
    b.evaluate<{ mainLeft: number; mainTop: number; logoRight: number; logoBottom: number }>(`(() => {
      const main = document.querySelector('main').getBoundingClientRect();
      const logo = [...document.images].find((i) => !i.closest('main')).getBoundingClientRect();
      return { mainLeft: main.left, mainTop: main.top, logoRight: logo.right, logoBottom: logo.bottom };
    })()`);
  const menuStops = (stops: Stop[]) => stops.filter((s) => !s.inMain && (s.href === '/clients' || s.href === '/staff' || s.text === 'Sign out'));

  test.each([360, 759])('criterion 3: at %i px it is a top bar whose closed links Tab cannot reach', async (width) => {
    await visit('/clients', 'owner', width);
    expect(await button()).toEqual({ shown: true, expanded: 'false' });
    expect((await boxes()).logoBottom).toBeLessThanOrEqual((await boxes()).mainTop + 1);
    const stops = await tabThrough();
    expect(stops.some((s) => s.text === 'Menu')).toBe(true);
    expect(menuStops(stops)).toEqual([]);
  }, 60_000);

  test.each(['Enter', 'Space'] as const)('criterion 3: %s on the Menu button opens it, pushing the page down', async (key) => {
    await visit('/clients', 'owner', 390);
    const closed = (await boxes()).mainTop;
    await focusButton();
    await b.press(key);
    await b.waitFor('the menu to open', async () => (await button())?.expanded === 'true');
    expect((await boxes()).mainTop).toBeGreaterThan(closed);
    // From the button, the next Tabs go through the opened menu.
    const stops = await tabThrough(3);
    expect(menuStops(stops).map((s) => s.text)).toEqual(['Clients', 'Staff', 'Sign out']);
  }, 60_000);

  test.each([760, 1360])('criterion 3: at %i px the menu shows on the left and there is no Menu button', async (width) => {
    await visit('/clients', 'owner', width);
    expect((await button())?.shown ?? false).toBe(false);
    const got = await menu();
    expect(got.links.map((l) => [l.href, l.shown])).toEqual(expect.arrayContaining([['/clients', true], ['/staff', true]]));
    expect((await boxes()).mainLeft).toBeGreaterThanOrEqual((await boxes()).logoRight);
  }, 60_000);
});

// ---------------------------------------------------------------- criterion 4
describe('criterion 4: progress', () => {
  const secondGroup = (d: any) => d.audience.push({ who: 'Cafes' });
  const CASES: [string, () => Promise<string>, number, number, string[]][] = [
    ['a minimal brief', async () => (await create(w, minimal())).id, 2, 20, []],
    ['a full brief', () => make(), 20, 20, []],
    ['a regulated industry without rules', () => draft((d) => (d.rules.regulated_industry = true)), 20, 21, ['Industry rules']],
    ['a regulated industry with rules', () => draft((d) => Object.assign(d.rules, { regulated_industry: true, industry_rules: ['No claims'] })), 21, 21, []],
    ['a second audience group with one answer', () => draft(secondGroup), 21, 22, ['Audience 2: their problem']],
    ['"none" for things to avoid', () => draft((d) => (d.brand.avoid = [])), 20, 20, []],
    ['things to avoid left out', () => draft((d) => delete d.brand.avoid), 19, 20, ['Things to avoid']],
    ['optional answers as well', () => draft((d) => (d.business.competitors = ['Other'])), 20, 20, []],
  ];

  test.each(CASES)('criterion 4: %s shows the count, the bar and the same number of missing answers', async (_what, setup, answered, total, listed) => {
    await visit(`/clients/${await setup()}`);
    const text = await mainText();
    expect(text).toContain(`${answered} of ${total} answered`);
    expect(await b.progressBars()).toEqual([{ name: 'Required answers', value: answered, max: total }]);
    const items = await missingItems();
    expect(items).toHaveLength(total - answered);
    expect(items.map((i) => i.name)).toEqual(expect.arrayContaining(listed));
    if (answered === total) expect(text).toContain('Nothing is missing.');
    else expect(text).not.toContain('Nothing is missing.');
  }, 60_000);
});

// ---------------------------------------------------------------- criterion 5
describe('criterion 5: what needs doing', () => {
  const places = () =>
    b.evaluate<Record<string, { left: number; top: number; right: number }>>(
      `Object.fromEntries([...document.querySelectorAll('main h2')].map((h) => {
        const { left, top, right } = h.getBoundingClientRect();
        return [h.textContent.trim(), { left, top, right }];
      }))`,
    );

  test.each([1360, 800, 390])('criterion 5: at %i px missing answers come first, then suggestions, placed beside or above the record', async (width) => {
    const id = (await create(w, minimal())).id;
    await addRun(w, id, { 'business.industry': suggest('Bakery') });
    await visit(`/clients/${id}`, 'approver', width);
    const at = await places();
    const [missing, suggestions, record, posts] = ['Missing required answers', 'Suggestions', 'Draft brief', 'Past posts'].map((name) => {
      expect(at[name], name).toBeDefined();
      return at[name]!;
    });
    expect(missing!.top).toBeLessThan(suggestions!.top);
    expect(posts!.top).toBeGreaterThan(record!.top);
    if (width === 1360) {
      expect(missing!.left).toBeGreaterThan(record!.right - 1);
      expect(missing!.left).toBeGreaterThan(posts!.left);
    } else {
      expect(suggestions!.top).toBeLessThan(record!.top);
    }
  }, 60_000);
});

// ---------------------------------------------------------------- criterion 6
const FORM = [
  'What they sell', 'Industry', 'Countries and cities served', 'Outcome wanted', 'The one number that decides success', 'Deadline',
  'Who they are', 'Their problem', 'Offer 1: name', 'Offer 1: details', 'Monthly ad budget', 'Voice', 'Things to avoid',
  'Channels available', 'Conversion tracking tested', 'Banned claims', 'Regulated industry', 'Approvals the client can give per week',
];

describe('criterion 6: plain question names', () => {
  test('criterion 6: missing answers carry the form labels, then the section', async () => {
    await visit(`/clients/${(await create(w, minimal())).id}`);
    const items = await missingItems();
    expect(items.map((i) => i.name).sort()).toEqual([...FORM].sort());
    const of = (name: string) => items.find((i) => i.name === name)!.text;
    expect(of('Industry')).toContain('Business');
    expect(of('Who they are')).toContain('Audience');
  }, 60_000);

  test('criterion 6: every answer of the record and every suggestion has a plain name', async () => {
    const id = await draft((d) => {
      Object.assign(d.business, { why_customers_choose_them: ['Fresh'], competitors: ['Other'] });
      d.audience = [1, 2].map((i) => ({ who: `Who ${i}`, problem: `Problem ${i}`, objections: ['Price'], questions_they_ask: ['Open?'] }));
      d.offers = [1, 2, 3, 4].map((i) => ({ name: `Name ${i}`, details: `Details ${i}`, valid_until: '2027-03-31' }));
      Object.assign(d.brand, { languages: ['English'], examples_they_like: ['This'] });
      Object.assign(d.channels, { past_results: 'Some', email_list_size: 5 });
      d.measurement.notes = 'Note';
      d.rules.industry_rules = ['Rule'];
      d.capacity.client_can_supply = ['Photos'];
    });
    await visit(`/clients/${id}`);
    const expected = [
      ...FORM, 'Website', 'Why customers choose them', 'Competitors', 'Current value', 'Target value', 'Value of one lead, sale or booking',
      'Their objections', 'Questions they ask', 'Audience 2: who they are', 'Audience 2: their problem', 'Audience 2: their objections',
      'Audience 2: questions they ask', 'Offer 1: valid until',
      ...[2, 3, 4].flatMap((i) => [`Offer ${i}: name`, `Offer ${i}: details`, `Offer ${i}: valid until`]),
      'Currency', 'Languages', 'Examples they like', 'Past results', 'Email list size', 'Tracking notes', 'Industry rules', 'What the client can supply',
    ];
    const names = await recordNames();
    expect([...names].sort()).toEqual([...expected].sort());
    for (const name of names) expect(name).not.toMatch(/_|cents|[a-z]\.[a-z0-9]/i);

    const other = (await create(w, minimal())).id;
    await addRun(w, other, { 'business.industry': suggest('Bakery') });
    await visit(`/clients/${other}`);
    expect(await b.evaluate(`[...document.querySelectorAll('main dt')].filter(${BEFORE_DRAFT}).map(${FIRST})`)).toEqual(['Industry']);
    expect((await missingItems()).find((i) => i.name === 'Industry')!.text).toContain('(suggestion to check)');
  }, 90_000);
});

// ---------------------------------------------------------------- criterion 8
describe('criterion 8: 360 px wide', () => {
  test('criterion 8: no signed-in page scrolls sideways with very long words', async () => {
    const long = (n: number) => 'W'.repeat(n);
    const brief: any = fullBrief();
    brief.business = { ...brief.business, what_they_sell: long(5_000), industry: long(5_000) };
    brief.offers = [{ name: long(5_000), details: long(5_000) }];
    const id = await make({ name: long(200), brief, pastPosts: [long(5_000)] });
    const gaps = (await create(w, minimal({ name: long(199) }))).id;
    await addRun(w, gaps, { 'business.industry': suggest(long(2_000), long(300)) }, long(3_000));
    for (const role of ROLES) {
      await sql(w.stack.owner, `update users set name = '${long(90)}${role}' where id = '${w.staff[role].person.id}'`);
    }
    try {
      for (const path of ['/', '/clients', '/clients/new', `/clients/${id}`, `/clients/${gaps}`, `/clients/${id}/edit`, '/staff']) {
        await visit(path, 'owner', 360);
        const widest = () =>
          b.evaluate<number>(`Math.max(document.documentElement.scrollWidth, ...[...document.querySelectorAll('h1, li, dt, dd, p')]
            .filter(${SHOWN}).map((e) => e.getBoundingClientRect().right))`);
        expect(await widest(), path).toBeLessThanOrEqual(360);
        // With the menu open, which shows the person's long name.
        await b.evaluate(`${MENU}.find((x) => x.tagName === 'BUTTON' && x.textContent.trim() === 'Menu').click()`);
        await b.waitFor('the menu to open', () => b.evaluate<boolean>(`Boolean(document.querySelector('[aria-expanded=true]'))`));
        expect(await widest(), `${path} with the menu open`).toBeLessThanOrEqual(360);
      }
    } finally {
      for (const role of ROLES) {
        await sql(w.stack.owner, `update users set name = '${w.staff[role].person.name.replace(/'/g, "''")}' where id = '${w.staff[role].person.id}'`);
      }
    }
  }, 120_000);
});

// ---------------------------------------------------------------- criterion 9
const headings = () =>
  b.evaluate<number[]>(`[...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => Number(h.tagName[1]))`);

describe('criterion 9: keyboard and headings', () => {
  const FOCUSABLE = `[...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
    .filter((e) => !e.disabled && !e.closest('[inert]') && ${SHOWN}(e)).map((e) => [...document.querySelectorAll('*')].indexOf(e))`;

  test.each([
    ['the client list', 1360, false],
    ['the client list', 390, false],
    ['a client page', 1360, true],
    ['a client page', 390, true],
  ])('criterion 9: on %s at %i px Tab reaches every control in order, outlined, starting at Skip to content', async (_what, width, client) => {
    const path = client ? `/clients/${await make()}` : '/clients';
    await visit(path, 'approver', width);
    const controls = await b.evaluate<number[]>(FOCUSABLE);
    const stops = await tabThrough(400);
    expect(stops[0]?.text).toBe('Skip to content');
    expect(stops[0]?.onScreen, 'the skip link shows when focused').toBe(true);
    expect(stops.map((s) => s.index)).toEqual(controls);
    expect(stops.filter((s) => !s.outlined)).toEqual([]);

    await visit(path, 'approver', width);
    await b.press('Tab');
    await b.press('Enter');
    await b.press('Tab');
    expect(await b.evaluate(`Boolean(document.activeElement.closest('main'))`), 'Skip to content skips the menu').toBe(true);
  }, 90_000);

  test('criterion 9: each signed-in page has one h1 and skips no heading level', async () => {
    const id = await make();
    const gaps = (await create(w, minimal())).id;
    for (const path of ['/', '/clients', '/clients/new', `/clients/${id}`, `/clients/${gaps}`, `/clients/${id}/edit`, '/staff']) {
      await visit(path, 'owner');
      const levels = await headings();
      expect(levels.filter((l) => l === 1), path).toHaveLength(1);
      expect(levels[0], path).toBe(1);
      levels.forEach((level, i) => i && expect(level - levels[i - 1]!, `${path}: ${levels}`).toBeLessThanOrEqual(1));
    }
    // The draft groups its answers under the form's sections.
    await visit(`/clients/${id}`);
    const sections = await b.evaluate<string[]>(`[...document.querySelectorAll('main h3')].map((h) => h.textContent.trim())`);
    expect(sections).toEqual(expect.arrayContaining(['Business', 'Goal', 'Audience', 'Offers']));
  }, 90_000);
});

// ---------------------------------------------------------------- criterion 10
describe('criterion 10: fonts served by the app', () => {
  test('criterion 10: headings are drawn in Poppins, text in Inter, and every request goes to the app', async () => {
    const id = await make();
    b.requests.length = 0;
    for (const [path, role] of [['/sign-in', null], ['/health', null], ['/clients', 'owner'], ['/staff', 'owner'], [`/clients/${id}`, 'owner']] as const) {
      await visit(path, role);
      const families = async (selector: string) => (await b.fontsOf(selector)).filter((f) => f.isCustomFont).map((f) => f.familyName);
      expect(await families('h1'), `${path} heading`).toEqual([expect.stringMatching(/^poppins/i)]);
    }
    const body = (await b.fontsOf('main dd')).filter((f) => f.isCustomFont).map((f) => f.familyName);
    expect(body).toEqual([expect.stringMatching(/^inter/i)]);
    expect(b.requests.some((url) => /\.woff2(\?|$)/.test(url))).toBe(true);
    expect(b.requests.filter((url) => !url.startsWith('data:') && new URL(url).host !== new URL(w.origin).host)).toEqual([]);
  }, 90_000);
});

// ---------------------------------------------------------------- criterion 11
describe('criterion 11: roles, separation and markup', () => {
  const controls = () =>
    b.evaluate<string[]>(`[...document.querySelectorAll('main a, main button')].map((e) => e.textContent.trim())`);

  test('criterion 11: viewers get no Submit a client, Edit brief or Read the website; approvers and owners do', async () => {
    const id = await make();
    for (const role of ROLES) {
      await visit(`/clients/${id}`, role);
      const got = await controls();
      expect(got).toContain('All clients');
      expect(got.includes('Edit brief'), role).toBe(role !== 'viewer');
      expect(got.includes('Read the website'), role).toBe(role !== 'viewer');
      await visit('/clients', role);
      expect((await controls()).includes('Submit a client'), role).toBe(role !== 'viewer');
    }
    await confirm(w, id);
    await visit(`/clients/${id}`, 'owner');
    expect(await controls()).not.toContain('Edit brief');
  }, 90_000);

  test("criterion 11: one client's page shows nothing of another's", async () => {
    const one = await make({ name: 'AAAmine', brief: fullBrief('AAAanswer'), pastPosts: ['AAApost'] });
    const two = await make({ name: 'BBBother', brief: fullBrief('BBBanswer'), pastPosts: ['BBBpost'] });
    await addRun(w, two, { 'brand.languages': suggest(['BBBsuggestion']) });
    const got = await page(w, `/clients/${one}`);
    for (const mine of ['AAAmine', 'AAAanswer', 'AAApost']) expect(got.html).toContain(mine);
    expect(got.html).not.toContain('BBB');
  });

  test('criterion 11: HTML in names and answers stays plain text, on the page and in the menu', async () => {
    const evil = '<img src=x onerror="window.pwned=1">';
    const brief: any = fullBrief();
    brief.business.industry = evil;
    const id = await make({ name: `${evil}name`, brief, pastPosts: [evil] });
    const { name, id: person } = w.staff.viewer.person as { name: string; id: string };
    await sql(w.stack.owner, `update users set name = '${evil}' where id = '${person}'`);
    try {
      for (const path of ['/clients', `/clients/${id}`]) {
        await visit(path, 'viewer');
        expect((await menu()).words).toContain(evil);
        expect(await mainText()).toContain(evil);
        expect(await b.evaluate(`[window.pwned ?? null, document.querySelectorAll('img[onerror]').length]`)).toEqual([null, 0]);
      }
    } finally {
      await sql(w.stack.owner, `update users set name = '${name.replace(/'/g, "''")}' where id = '${person}'`);
    }
  }, 60_000);
});
