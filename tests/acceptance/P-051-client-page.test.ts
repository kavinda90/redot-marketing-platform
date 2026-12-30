// P-051 criteria 1 to 4 and 8: the dark line above the sections of the client's record.
/* eslint-disable @typescript-eslint/no-explicit-any -- briefs here are built freely */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeWorld, create, fullBrief, minimal, submission, world, type World } from './P-003-helpers';
import { addVersion } from './P-040-helpers';
import { openBrowser, type Browser } from './P-049-helpers';
import { levels, visit, type Role } from './P-050-helpers';

let w: World;
let b: Browser;
beforeAll(async () => {
  w = await world('p051page');
  b = await openBrowser(w);
}, 500_000);
afterAll(async () => {
  await b?.close();
  await closeWorld(w);
}, 60_000);

const TITLES = ['Business', 'Goal', 'Audience', 'Offers', 'Budget', 'Brand', 'Channels', 'Measurement and rules', 'Capacity'];

interface Line {
  heading: string;
  level: string;
  border: string;
  marginTop: string;
  paddingTop: string;
  headingMarginTop: string;
  /** From the bottom of what comes before to the line, and from the line to the heading. */
  above: number | null;
  below: number;
  left: number;
  right: number;
}

/** Every element of the page that has a dark 2 px line on top. */
const lines = () =>
  b.evaluate<Line[]>(`[...document.querySelectorAll('main, main *')].filter((e) => {
    const s = getComputedStyle(e);
    return s.borderTopStyle === 'solid' && s.borderTopWidth === '2px' && s.borderTopColor === 'rgb(31, 31, 31)' && e.getClientRects().length;
  }).map((e) => {
    const s = getComputedStyle(e);
    const h = e.querySelector('h2, h3');
    const box = e.getBoundingClientRect();
    const before = e.previousElementSibling;
    return {
      heading: h ? h.textContent.trim() : e.tagName,
      level: h ? h.tagName : '',
      border: s.borderTopWidth + ' ' + s.borderTopStyle + ' ' + s.borderTopColor,
      marginTop: s.marginTop,
      paddingTop: s.paddingTop,
      headingMarginTop: h ? getComputedStyle(h).marginTop : '',
      above: before ? Math.round(box.top - before.getBoundingClientRect().bottom) : null,
      below: h ? Math.round(h.getBoundingClientRect().top - box.top - 2) : -1,
      left: box.left,
      right: box.right,
    };
  })`);

const headings = (selector: string) =>
  b.evaluate<string[]>(`[...document.querySelectorAll('${selector}')].map((h) => h.textContent.trim())`);
const spacing = ({ border, marginTop, paddingTop, headingMarginTop, above, below }: Line) => ({
  border, marginTop, paddingTop, headingMarginTop, above, below,
});

/** What a section of the new client form looks like. */
async function formSection(width: number) {
  await visit(b, '/clients/new', 'approver', width);
  const found = (await lines()).find((l) => l.heading === 'Goal');
  expect(found).toMatchObject({ border: '2px solid rgb(31, 31, 31)', above: 32, below: 12 });
  return spacing(found!);
}

const open = (id: string, role: Role = 'approver', width = 1360) => visit(b, `/clients/${id}`, role, width);

describe('criterion 1: the line above each section of the record', () => {
  test.each([1360, 360])('criterion 1: at %i px each section has the same line and space as a form section', async (width) => {
    const { id } = await create(w);
    const form = await formSection(width);
    await open(id, 'approver', width);
    expect(await headings('.record-column h3')).toEqual(TITLES);
    const found = (await lines()).filter((l) => l.level === 'H3');
    expect(found.map((l) => l.heading)).toEqual(TITLES);
    for (const line of found) expect(spacing(line), line.heading).toEqual(form);
  }, 90_000);

  test('criterion 1: the lines are as wide as the record and do not run under the cards', async () => {
    const { id } = await create(w);
    await open(id);
    const [column, cards] = await b.evaluate<{ left: number; right: number }[]>(
      `['.record-column', '.todo-column'].map((s) => document.querySelector(s).getBoundingClientRect().toJSON())`,
    );
    const found = await lines();
    expect(found).toHaveLength(TITLES.length + 1);
    for (const line of found) {
      expect([line.left, line.right], line.heading).toEqual([column!.left, column!.right]);
      expect(line.right).toBeLessThan(cards!.left);
    }
  }, 90_000);
});

describe('criterion 2: Past posts, Draft brief and the cards', () => {
  test.each([
    ['with posts', ['First post', 'Second post']],
    ['without posts', []],
  ])('criterion 2: Past posts has the line %s, and nothing else has one', async (_, pastPosts) => {
    const { id } = await create(w, submission({ pastPosts }));
    const form = await formSection(1360);
    for (const role of ['owner', 'viewer'] as const) {
      await open(id, role);
      const found = await lines();
      // Exactly these: none on "Draft brief" or on the two cards.
      expect(found.map((l) => l.heading)).toEqual([...TITLES, 'Past posts']);
      const past = found.at(-1)!;
      expect(past.level).toBe('H2');
      expect(spacing(past)).toEqual(form);
      expect(await headings('main h2')).toEqual(['Missing required answers', 'Campaigns', 'Suggestions', 'Draft brief', 'Past posts']);
      const inside = await b.evaluate<string>(
        `[...document.querySelectorAll('.record-column h2')].find((h) => h.textContent === 'Past posts').parentElement.innerText`,
      );
      for (const text of pastPosts.length ? pastPosts : ['None.']) expect(inside).toContain(text);
      expect(inside).not.toContain('Approvals the client can give');
    }
  }, 120_000);
});

describe('criterion 3: a section with no answers', () => {
  test('criterion 3: shows neither heading nor line', async () => {
    const { id } = await create(w, minimal());
    await open(id);
    expect(await headings('.record-column h3')).toEqual(['Business', 'Budget']);
    expect((await lines()).map((l) => l.heading)).toEqual(['Business', 'Budget', 'Past posts']);
  }, 60_000);

  test('criterion 3: with no answers at all, only Past posts has a line', async () => {
    const { id } = await create(w, minimal());
    await addVersion(w, id, 2, { sources: {} });
    await open(id);
    expect(await headings('.record-column h3')).toEqual([]);
    expect((await lines()).map((l) => [l.heading, l.above])).toEqual([['Past posts', 32]]);
  }, 60_000);
});

describe('criterion 4: the page and both forms use the same titles', () => {
  test('criterion 4: the record, the new client form and the edit form list the nine titles in order', async () => {
    const brief: any = fullBrief();
    brief.business.competitors = ['Other bakery'];
    brief.audience[0].objections = ['Too dear'];
    brief.measurement.notes = 'Pixel only';
    const { id } = await create(w, submission({ brief }));

    await open(id);
    expect(await headings('.record-column h3')).toEqual(TITLES);
    // Answers the forms do not ask for are under their section too.
    for (const [title, answer] of [['Business', 'Other bakery'], ['Audience', 'Too dear'], ['Measurement and rules', 'Pixel only']]) {
      const text = await b.evaluate<string>(
        `[...document.querySelectorAll('.record-column h3')].find((h) => h.textContent === '${title}').parentElement.innerText`,
      );
      expect(text).toContain(answer);
    }
    await visit(b, '/clients/new', 'approver');
    expect(await headings('main form h2')).toEqual(['Client', ...TITLES, 'Examples of their posts']);
    await visit(b, `/clients/${id}/edit`, 'approver');
    expect(await headings('main form h2')).toEqual(TITLES);
  }, 90_000);
});

test('criterion 8: at 360 px the page with huge answers does not scroll sideways, and no heading level is skipped', async () => {
  const long = 'W'.repeat(5_000);
  const brief: any = fullBrief();
  brief.business.what_they_sell = long;
  brief.offers = [{ name: long, details: long }];
  const full = await create(w, submission({ name: 'W'.repeat(200), brief, pastPosts: [long] }));
  const gaps = await create(w, minimal());
  for (const [id, count] of [[full.id, 10], [gaps.id, 3]] as const) {
    await open(id, 'approver', 360);
    expect(await b.evaluate<number>('document.documentElement.scrollWidth')).toBeLessThanOrEqual(360);
    const found = await lines();
    expect(found).toHaveLength(count);
    for (const line of found) expect(line.right, line.heading).toBeLessThanOrEqual(360);
    const got = await levels(b);
    expect(got[0]).toBe(1);
    got.forEach((level, i) => i && expect(level - got[i - 1]!, `${got}`).toBeLessThanOrEqual(1));
  }
}, 90_000);
