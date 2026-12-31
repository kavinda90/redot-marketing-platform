// P-007 criteria 1 to 6, 8 to 11, 13 to 15: the client page and the plan page of the built app, in a headless Chrome.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql } from './P-001-helpers';
import { page } from './P-003-helpers';
import { MONDAY, addDays, day, plan, seed, slot, todayIn } from './P-006-helpers';
import {
  UNTOUCHED, addPlan, closeEnvironment, decideInDb, environment, generate, objection, objections, planPath, planned,
  stored, whileLocked, type Env,
} from './P-007-helpers';
import { openBrowser, type Browser } from './P-049-helpers';

let env: Env;
let b: Browser;
beforeAll(async () => {
  env = await environment('p007pages');
  b = await openBrowser(env.w);
}, 500_000);
afterAll(async () => {
  await b?.close();
  await closeEnvironment(env);
}, 60_000);

type Role = 'owner' | 'approver' | 'viewer';

async function visit(path: string, role: Role = 'approver', width = 1360) {
  await b.as(role);
  await b.width(width);
  await b.goto(path);
}
const mainText = () => b.evaluate<string>(`document.querySelector('main').innerText`);
const shows = (what: string) => b.waitFor(`the page to say "${what}"`, async () => (await mainText()).includes(what));
const buttons = () => b.evaluate<string[]>(`[...document.querySelectorAll('main button')].map((e) => e.textContent.trim())`);
const press = (label: string) =>
  b.evaluate(`(() => {
    const button = [...document.querySelectorAll('main button')].find((e) => e.textContent.trim() === ${JSON.stringify(label)});
    if (!button) throw new Error('no button ' + ${JSON.stringify(label)});
    button.click();
  })()`);
const type = (value: string) =>
  b.evaluate(`(() => {
    const box = document.querySelector('main textarea');
    if (!box) throw new Error('no note field');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, ${JSON.stringify(value)});
    box.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
const typed = () => b.evaluate<string>(`document.querySelector('main textarea').value`);

const DECIDE = ['Approve plan', 'Send back with this note', 'Reject and end this campaign'];
const date = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

/** A plan using every field of the schema, each with its own words. The calendar is out of date order. */
const rich = () =>
  plan({
    summary: 'SUMMARYwords',
    starts_on: day(3),
    ends_on: day(60),
    target: { metric: 'METRICorders', low: 20, high: 30, reasoning: 'REASONINGwords', confidence: 'medium' },
    themes: [
      { name: 'THEMEone', message: 'MESSAGEone', audience: 'AUDIENCEone', why: 'WHYone' },
      { name: 'THEMEtwo', message: 'MESSAGEtwo', audience: 'AUDIENCEtwo', why: 'WHYtwo' },
    ],
    channels: [
      { channel: 'facebook', role: 'ROLEfacebook', ads_cents: 0, metric: 'CHMETRICfacebook' },
      { channel: 'meta_ads', role: 'ROLEads', ads_cents: 150_000, metric: 'CHMETRICads' },
      { channel: 'instagram', role: 'ROLEinsta', ads_cents: 2_550, metric: 'CHMETRICinsta' },
    ],
    channels_left_out: [
      { channel: 'email', why: 'LEFTOUTemail' },
      { channel: 'blog', why: 'LEFTOUTblog' },
    ],
    total_ads_cents: 152_550,
    calendar: [
      { ...slot(day(40), 'instagram', 'THEMEtwo'), idea: 'IDEAlast', format: 'FORMATlast', call_to_action: 'CTAlast' },
      { ...slot(day(5), 'facebook', 'THEMEone'), idea: 'IDEAfirst', format: 'FORMATfirst', call_to_action: 'CTAfirst', needs_from_client: 'NEEDSphotos' },
      { ...slot(day(20), 'meta_ads', 'THEMEone'), idea: 'IDEAmiddle', format: 'FORMATmiddle', call_to_action: 'CTAmiddle' },
    ],
    evidence: [
      { claim: 'CLAIMclient', basis: 'client' },
      { claim: 'CLAIMsource', basis: 'source', url: 'https://source.example/report' },
      { claim: 'CLAIMassumed', basis: 'assumption' },
    ],
    risks: ['RISKone', 'RISKtwo'],
    stop_or_change_if: [{ check_on: day(30), condition: 'CONDITIONwords', then: 'THENwords' }],
  });

describe('criterion 1: the campaign list on the client page', () => {
  const row = (name: string) =>
    b.evaluate<{ href: string | null; text: string }>(`(() => {
      const link = [...document.querySelectorAll('main a')].find((a) => a.textContent.trim() === ${JSON.stringify(name)});
      if (!link) return { href: null, text: '' };
      return { href: link.getAttribute('href'), text: (link.closest('li') ?? link.parentElement).innerText };
    })()`);

  test("criterion 1: each campaign has its name, its newest plan's version and state, or No plan yet, and a link", async () => {
    const ids = await seed(env.db);
    const { brief_id } = await env.db.owner.campaigns.findUniqueOrThrow({ where: { id: ids.campaignId } });
    const campaign = async (name: string, status = 'planning') => {
      const { id } = await env.db.owner.campaigns.create({ data: { client_id: ids.clientId, brief_id, name, status } });
      return { clientId: ids.clientId, campaignId: id };
    };
    const want: [string, string, { clientId: string; campaignId: string }][] = [['Spring', 'No plan yet', ids]];
    const add = async (name: string, status: string, expected: string, versions: ('proposed' | 'approved' | 'rejected' | 'replaced')[]) => {
      const c = await campaign(name, status);
      for (const [i, state] of versions.entries()) {
        const made = await addPlan(env, c, plan(), i + 1);
        if (state !== 'proposed') await decideInDb(env, made.planId, state);
      }
      want.push([name, expected, c]);
    };
    await add('Waiting one', 'planning', 'Version 2, waiting for a decision', ['rejected', 'proposed']);
    await add('Approved one', 'active', 'Version 1, approved', ['approved']);
    await add('Sent back one', 'planning', 'Version 1, sent back', ['rejected']);
    await add('Rejected one', 'done', 'Version 3, rejected', ['rejected', 'rejected', 'rejected']);
    await add('Replaced one', 'planning', 'Version 1, replaced', ['replaced']);

    const other = await seed(env.db);
    await env.db.owner.campaigns.update({ where: { id: other.campaignId }, data: { name: 'OTHERclientcampaign' } });

    await visit(`/clients/${ids.clientId}`);
    for (const [name, expected, c] of want) {
      const got = await row(name);
      expect(got.href, name).toBe(planPath(c));
      expect(got.text, name).toContain(expected);
    }
    expect(await mainText()).toContain('Campaigns');
    expect(await mainText()).not.toContain('OTHERclientcampaign');
    expect(await mainText()).not.toContain('No campaigns yet.');
  }, 60_000);

  test('criterion 1: with none, the client page says so', async () => {
    const ids = await seed(env.db);
    await env.db.owner.campaigns.delete({ where: { id: ids.campaignId } });
    await visit(`/clients/${ids.clientId}`, 'viewer');
    expect(await mainText()).toContain('No campaigns yet.');
  }, 60_000);

  test('criterion 1: a campaign with no plan says No plan yet on its page, with no decision or objections', async () => {
    const ids = await seed(env.db);
    await visit(planPath(ids));
    const text = await mainText();
    expect(text).toContain('No plan yet.');
    expect(text).not.toMatch(/your decision|critic.s objections/i);
    // P-053: a campaign with no plan now offers exactly one button, to an approver and not to a viewer.
    expect(await buttons()).toEqual(['Start planning']);
    await visit(planPath(ids), 'viewer');
    expect(await mainText()).toContain('No plan yet.');
    expect(await buttons()).toEqual([]);
  }, 60_000);
});

describe('criterion 2: the newest version, every field', () => {
  test('criterion 2: the whole plan is shown, the calendar in date order and money in the client currency', async () => {
    const old = await planned(env, plan({ summary: 'OLDsummary' }));
    await decideInDb(env, old.planId, 'rejected', 'n');
    const p = await addPlan(env, old, rich(), 2);
    await visit(planPath(p), 'viewer');
    const text = await mainText();
    expect(await b.evaluate(`document.querySelector('main h1').textContent.trim()`)).toBe('Spring');
    expect(text).toContain('Version 2');
    expect(text).not.toContain('OLDsummary');
    for (const words of [
      'SUMMARYwords', date(day(3)), date(day(60)), 'METRICorders', '20 to 30', 'REASONINGwords', 'Confidence: medium',
      'THEMEone', 'MESSAGEone', 'AUDIENCEone', 'WHYone', 'THEMEtwo', 'MESSAGEtwo', 'AUDIENCEtwo', 'WHYtwo',
      'Facebook', 'Meta ads', 'Instagram', 'ROLEfacebook', 'ROLEads', 'ROLEinsta', 'CHMETRICfacebook', 'CHMETRICads', 'CHMETRICinsta',
      'CAD 0.00', 'CAD 1500.00', 'CAD 25.50', 'Total', 'CAD 1525.50',
      'Email', 'LEFTOUTemail', 'Blog', 'LEFTOUTblog',
      date(day(5)), date(day(20)), date(day(40)), 'FORMATfirst', 'IDEAfirst', 'CTAfirst', 'NEEDSphotos', 'FORMATmiddle', 'IDEAmiddle',
      'CTAmiddle', 'FORMATlast', 'IDEAlast', 'CTAlast',
      'CLAIMclient', 'From the client', 'CLAIMsource', 'From a source', 'https://source.example/report', 'CLAIMassumed', 'Assumption, not checked',
      'RISKone', 'RISKtwo', date(day(30)), 'CONDITIONwords', 'THENwords',
    ]) {
      expect(text, words).toContain(words);
    }
    const order = ['IDEAfirst', 'IDEAmiddle', 'IDEAlast'].map((words) => text.indexOf(words));
    expect(order).toEqual([...order].sort((x, y) => x - y));
    // Evidence addresses are text, not links.
    expect(await b.evaluate(`document.querySelectorAll('main a[href*="source.example"]').length`)).toBe(0);
  }, 60_000);
});

describe('criterion 3: earlier versions', () => {
  test('criterion 3: each shows its decision, who, when and the note', async () => {
    const one = await planned(env);
    await decideInDb(env, one.planId, 'rejected', 'NOTEsentback');
    const two = await addPlan(env, one, plan(), 2);
    await decideInDb(env, two.planId, 'approved');
    await env.db.owner.campaign_plans.update({ where: { id: two.planId }, data: { status: 'replaced', decided_by: env.db.approver } });
    const three = await addPlan(env, one, plan(), 3);
    await decideInDb(env, three.planId, 'approved');
    await addPlan(env, one, plan(), 4);
    await visit(planPath(one), 'viewer');
    const text = await mainText();
    const who = env.w.staff.approver.person.name;
    for (const [version, state] of [[1, 'sent back'], [2, 'replaced'], [3, 'approved']] as const) {
      expect(text).toMatch(new RegExp(`Version ${version}, ${state} by ${who} on \\d{1,2} \\w+ \\d{4}`));
    }
    expect(text).toContain('NOTEsentback');
    expect(text).toContain('No note.');
  }, 60_000);

  test('criterion 3: the first version says so', async () => {
    await visit(planPath(await planned(env)));
    expect(await mainText()).toContain('This is the first version.');
  }, 60_000);
});

describe('criterion 4: deciding on the page', () => {
  test.each([
    ['approver', 'Approve plan', '', 'Approved by', 'approved', 'active'],
    ['owner', 'Send back with this note', 'NOTEspendless', 'Sent back by', 'rejected', 'planning'],
    ['approver', 'Reject and end this campaign', 'NOTEnotnow', 'Rejected by', 'rejected', 'done'],
  ] as const)('criterion 4: an %s presses "%s", and the page shows the decision with no buttons', async (role, button, note, words, status, campaign) => {
    const p = await planned(env);
    await visit(planPath(p), role);
    expect(await buttons()).toEqual(expect.arrayContaining(DECIDE));
    if (note) await type(note);
    await press(button);
    await shows(`${words} ${env.w.staff[role].person.name} on `);
    expect(await stored(env, p)).toMatchObject({ plan: status, campaign, by: env.w.staff[role].person.id, note: note || null });
    for (const label of DECIDE) expect(await buttons()).not.toContain(label);
    const text = await mainText();
    if (note) expect(text).toContain(note);
    // P-053 replaced the sentence that said the next version does not start by itself yet.
    if (words === 'Sent back by') expect(text).toContain('The next version starts when an approver or owner asks for it.');
    if (words === 'Rejected by') expect(text).toContain('This campaign has ended.');
    // The same after a fresh load.
    await visit(planPath(p), role);
    expect(await mainText()).toContain(`${words} ${env.w.staff[role].person.name}`);
    for (const label of DECIDE) expect(await buttons()).not.toContain(label);
  }, 90_000);
});

describe('criterion 5: a refused decision keeps what was typed', () => {
  test.each([
    ['Send back with this note', '   ', 'Write a note that says what to change.'],
    ['Approve plan', 'NOTEkept', 'An approval cannot carry a note. Clear the note, or send the plan back.'],
    ['Send back with this note', 'k'.repeat(5001), 'Use 5,000 characters or fewer.'],
  ])('criterion 5: "%s" shows why and keeps the note', async (button, note, message) => {
    const p = await planned(env);
    await visit(planPath(p));
    await type(note);
    await press(button);
    await shows(message);
    expect(await typed()).toBe(note);
    expect(await stored(env, p)).toEqual(UNTOUCHED);
  }, 60_000);
});

describe('criteria 6 and 8: the page is out of date', () => {
  test('criterion 8: a newer version arrived after the page was opened: nothing is approved, and the note stays', async () => {
    const p = await planned(env);
    await visit(planPath(p));
    const newer = await addPlan(env, p, plan({ summary: 'CHANGEDafter' }), 2);
    await press('Approve plan');
    await shows('This plan has already been decided or has changed. Nothing was saved. Reload the page.');
    expect(await mainText()).toContain('See the newest version');
    expect(await stored(env, p)).toEqual(UNTOUCHED);
    expect(await stored(env, newer)).toEqual(UNTOUCHED);
  }, 60_000);

  test('criterion 6: someone else decided after the page was opened', async () => {
    const p = await planned(env);
    await visit(planPath(p));
    await decideInDb(env, p.planId, 'approved');
    await type('NOTEkept');
    await press('Send back with this note');
    await shows('Reload the page.');
    expect(await typed()).toBe('NOTEkept');
    expect(await stored(env, p)).toMatchObject({ plan: 'approved', note: null });
  }, 60_000);

  test('criterion 8: a campaign no longer being planned has no buttons', async () => {
    const p = await planned(env, plan(), { status: 'paused' });
    await visit(planPath(p));
    expect(await mainText()).toContain('This campaign is no longer being planned, so this plan cannot be decided.');
    for (const label of DECIDE) expect(await buttons()).not.toContain(label);
  }, 60_000);
});

describe('criterion 9: a damaged plan', () => {
  test('criterion 9: it is not shown and has no approve button, and can be sent back', async () => {
    const p = await planned(env, plan({ summary: 'DAMAGEDsummary', surprise: 'DAMAGEDextra' }));
    await visit(planPath(p));
    const text = await mainText();
    expect(text).toContain('This plan is damaged and cannot be shown.');
    expect(text).toContain('It cannot be approved. Send it back or reject it.');
    expect(text).not.toContain('DAMAGED');
    expect(await buttons()).not.toContain('Approve plan');
    expect(await buttons()).toEqual(expect.arrayContaining(DECIDE.slice(1)));
    await type('Damaged');
    await press('Send back with this note');
    await shows('Sent back by');
    expect(await stored(env, p)).toMatchObject({ plan: 'rejected', campaign: 'planning' });
  }, 60_000);

  test.each([[{}], [[]], ['text'], [{ calendar: 'x', channels: 3 }]])('criterion 9: the page still answers for %j', async (data) => {
    const got = await page(env.w, planPath(await planned(env, data)));
    expect(got.status).toBe(200);
    expect(got.text).toContain('This plan is damaged and cannot be shown.');
  });
});

describe('criterion 10: a start date that has passed', () => {
  // Kiritimati (UTC+14) is always at least a day ahead of Pago Pago (UTC-11).
  const AHEAD = 'Pacific/Kiritimati';
  const BEHIND = 'Pacific/Pago_Pago';
  const starting = (starts_on: string) => plan({ starts_on, ends_on: addDays(MONDAY, 60) });

  test("criterion 10: judged by the client's timezone", async () => {
    const start = todayIn(BEHIND);
    const passed = await planned(env, starting(start), { timezone: AHEAD });
    const today = await planned(env, starting(start), { timezone: BEHIND });
    await visit(planPath(today));
    expect(await mainText()).not.toContain('which has passed');
    await visit(planPath(passed), 'viewer');
    expect(await mainText()).toContain(`This plan starts on ${date(start)}, which has passed.`);
    expect(await mainText()).not.toContain('You can still approve it.');
    await visit(planPath(passed));
    expect(await mainText()).toContain(`This plan starts on ${date(start)}, which has passed. You can still approve it.`);
    await press('Approve plan');
    await shows('Approved by');
    expect(await stored(env, passed)).toMatchObject({ plan: 'approved', campaign: 'active' });
  }, 60_000);
});

describe('criterion 11: viewers', () => {
  test('criterion 11: a viewer reads the plan and earlier versions, with no buttons or note field', async () => {
    const old = await planned(env);
    await decideInDb(env, old.planId, 'rejected', 'NOTEearlier');
    const p = await addPlan(env, old, plan({ summary: 'VIEWERreads' }), 2);
    await visit(planPath(p), 'viewer');
    const text = await mainText();
    expect(text).toContain('VIEWERreads');
    expect(text).toContain('NOTEearlier');
    expect(text).toContain('Waiting for an approver or owner to decide.');
    expect(await buttons()).toEqual([]);
    expect(await b.evaluate(`document.querySelectorAll('main textarea').length`)).toBe(0);
  }, 60_000);
});

describe('criterion 13: the database is slow while deciding on the page', () => {
  test('criterion 13: the page says it may not have been saved, keeps the note, and sending again works', async () => {
    const p = await planned(env);
    await visit(planPath(p));
    await type('NOTEslow');
    await whileLocked(env, `select 1 from campaigns where id = '${p.campaignId}' for update`, async () => {
      await press('Send back with this note');
      await shows('This decision may not have been saved. It is safe to send it again.');
      expect(await typed()).toBe('NOTEslow');
    });
    expect(await stored(env, p)).toEqual(UNTOUCHED);
    await press('Send back with this note');
    await shows('Sent back by');
    expect(await stored(env, p)).toMatchObject({ plan: 'rejected', note: 'NOTEslow', audit: ['plan.rejected'] });
  }, 60_000);
});

describe('criterion 14: HTML stays text', () => {
  test('criterion 14: in the plan, the notes and the objections', async () => {
    const evil = (where: string) => `<img src=x onerror="window.pwned=1">${where}`;
    const first = await planned(env);
    await decideInDb(env, first.planId, 'rejected', evil('NOTE'));
    const data = plan({ summary: evil('SUMMARY'), risks: [evil('RISK')] });
    const p = await generate(env, first, {
      lead: [plan({ summary: 'A draft' }), data],
      critic: [objections(objection(evil('OBJECTION')))],
    });
    await visit(planPath(p));
    const text = await mainText();
    for (const where of ['SUMMARY', 'RISK', 'NOTE', 'OBJECTION']) expect(text).toContain(evil(where));
    expect(await b.evaluate(`[window.pwned ?? null, document.querySelectorAll('img[onerror]').length]`)).toEqual([null, 0]);
  }, 60_000);
});

describe('criterion 15: the look and the places', () => {
  const headings = () =>
    b.evaluate<{ text: string; left: number; right: number; top: number }[]>(
      `[...document.querySelectorAll('main h2')].map((h) => {
        const { left, right, top } = h.getBoundingClientRect();
        return { text: h.textContent.trim(), left, right, top };
      })`,
    );
  const current = () =>
    b.evaluate<string[]>(
      `[...document.querySelectorAll('a[aria-current]')].filter((a) => !a.closest('main')).map((a) => a.getAttribute('href'))`,
    );

  test('criterion 15: both pages show Clients as the current screen', async () => {
    const p = await planned(env);
    for (const path of [`/clients/${p.clientId}`, planPath(p)]) {
      await visit(path);
      expect(await current(), path).toEqual(['/clients']);
    }
  }, 60_000);

  test.each([
    [1360, 'approver'],
    [390, 'approver'],
    [1360, 'viewer'],
    [390, 'viewer'],
  ] as const)('criterion 15: at %i px an %s sees the objections, then the decision, in the needs-doing column', async (width, role) => {
    const p = await generate(env, await seed(env.db), {
      lead: [plan({ summary: 'A draft' }), plan()],
      critic: [objections(objection('Check the budget'))],
    });
    await visit(planPath(p), role, width);
    const all = await headings();
    const find = (what: RegExp) => {
      const found = all.find((h) => what.test(h.text));
      expect(found, String(what)).toBeDefined();
      return found!;
    };
    const critic = find(/^critic.s objections$/i);
    const decision = find(role === 'viewer' ? /^decision$/i : /^your decision$/i);
    const summary = find(/^summary$/i);
    expect(critic.top).toBeLessThan(decision.top);
    if (width === 1360) {
      expect(critic.left).toBeGreaterThan(summary.right);
      expect(decision.left).toBeGreaterThan(summary.right);
    } else {
      expect(decision.top).toBeLessThan(summary.top);
    }
  }, 60_000);

  test('criterion 15: no sideways scrolling at 360 px with very long words', async () => {
    const long = (n = 3000) => 'W'.repeat(n);
    const ids = await seed(env.db);
    await env.db.owner.campaigns.update({ where: { id: ids.campaignId }, data: { name: long(200) } });
    const data = rich();
    data.summary = long(1200);
    data.target.metric = long();
    data.themes[0].name = long();
    data.themes[0].message = long();
    data.channels[0].role = long();
    data.channels_left_out[0].why = long();
    data.calendar[0].idea = long();
    data.calendar[0].theme = long();
    data.evidence[1].claim = long();
    data.evidence[1].url = `https://${long()}`;
    data.risks = [long()];
    const first = await addPlan(env, ids, plan());
    await decideInDb(env, first.planId, 'rejected', long());
    const p = await generate(env, ids, {
      lead: [plan({ summary: 'A draft' }), plan({ summary: long(1200), risks: [long()] })],
      critic: [objections(objection(long()))],
    });
    const full = await addPlan(env, await seed(env.db), data);
    const widest = () =>
      b.evaluate<number>(`Math.max(document.documentElement.scrollWidth, ...[...document.querySelectorAll('main h1, main h2, main h3, main li, main dt, main dd, main p, main button')]
        .filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().right))`);
    for (const path of [planPath(p), planPath(full), `/clients/${p.clientId}`]) {
      await visit(path, 'approver', 360);
      // The page with the long words, not an error page.
      expect(await mainText(), path).toContain('W'.repeat(200));
      expect(await widest(), path).toBeLessThanOrEqual(360);
    }
    await sql(env.w.stack.owner, `update campaigns set name = 'Spring' where id = '${ids.campaignId}'`);
  }, 120_000);
});
