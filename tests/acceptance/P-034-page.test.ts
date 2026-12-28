// P-034 criteria 1-8, 10-14: the /staff page and POST /staff/change on the built app.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SERVER_URL, sleep, sql } from './P-001-helpers';
import { Browser, DOMAIN, addPerson, sessionCount, signedIn } from './P-033-helpers';
import { closeWorld, formFor, member, send, staffPage, templates, textOf, world, type Answer, type Staff, type World } from './P-034-helpers';

let w: World;
let boss: Staff;
const form = templates(() => w);

beforeAll(async () => {
  w = await world('staffpage');
  boss = await member(w, 'owner');
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

const query = (q: string) => sql(w.stack.owner, q);
const state = () => query(`select (select coalesce(jsonb_agg(u order by id), '[]') from users u), (select count(*) from audit_log)`);
const row = (id: string) => query(`select name, email, role, active from users where id = '${id}'`);
const idOf = (email: string) => query(`select coalesce(string_agg(id::text, ','), '') from users where email = '${email}'`);
const audits = async (id: string) =>
  JSON.parse(await query(`select coalesce(json_agg(to_jsonb(a) order by id), '[]') from audit_log a where subject = '${id}'`)) as {
    detail: Record<string, unknown>;
  }[];
const activeOwners = async () => Number(await query(`select count(*) from users where role = 'owner' and active`));
const tag = () => randomBytes(5).toString('hex');

const post = (fields: [string, string][], as: Staff = boss) => send(w, '/staff/change', fields, { token: as.token });

/** A 303 back to /staff with a message code; returns the message page. */
async function message(reply: Answer, as: Staff = boss) {
  expect(reply.status, reply.text).toBe(303);
  const to = new URL(reply.location, w.origin);
  expect(to.pathname).toBe('/staff');
  expect(to.searchParams.get('message') ?? '', 'a message code').toMatch(/^[\w.-]{1,60}$/);
  expect([...to.searchParams.keys()]).toEqual(['message']);
  return { code: to.searchParams.get('message')!, page: await staffPage(w, as.token, to.pathname + to.search) };
}

/** Sends a change that must be refused with a message, and proves nothing changed. */
async function refusedWithMessage(fields: [string, string][], as: Staff = boss) {
  const before = await state();
  const reply = await post(fields, as);
  expect(await state()).toBe(before);
  const { code, page } = await message(reply, as);
  const plain = await staffPage(w, as.token);
  expect(page.text, `the page for message=${code} says something`).not.toBe(plain.text);
  return { code, page };
}

/** Leaves only these people as active owners. */
async function onlyOwners(...people: Staff[]) {
  const ids = people.map((p) => `'${p.id}'`).join(', ');
  await query(`update users set role = 'owner', active = true where id in (${ids})`);
  await query(`update users set role = 'viewer' where role = 'owner' and active and id not in (${ids})`);
}

/** The listed text for each name, without buttons; a select counts as the option it shows. */
function entry(html: string, name: string, everyName: string[]) {
  const listed = html
    .replace(/<(script|style|button)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<form\b(?:(?!<\/form>)[\s\S])*?type="email"[\s\S]*?<\/form>/gi, ' ')
    .replace(/<select\b[\s\S]*?<\/select>/gi, (s) => / selected(="")?/.exec(s) ? /<option\b[^>]* selected[^>]*>([^<]*)</.exec(s)![1]! : ' ');
  const text = textOf(listed);
  const at = text.indexOf(name);
  expect(at, `${name} is listed`).toBeGreaterThanOrEqual(0);
  const next = everyName.map((n) => text.indexOf(n)).filter((i) => i > at);
  return text.slice(at, Math.min(...next, at + 200));
}

describe('criterion 1: the list', () => {
  test('criterion 1: an owner sees everyone, active and inactive, with name, email, role and status', async () => {
    const people = [
      await addPerson(w.stack.owner, 'approver'),
      await addPerson(w.stack.owner, 'viewer', { active: false }),
      await addPerson(w.stack.owner, 'owner', { active: false }),
    ];
    const page = await staffPage(w, boss.token);
    const names = (await query('select name from users')).split('\n');
    for (const [i, person] of people.entries()) {
      const shown = entry(page.html, person.name, names);
      expect(shown).toContain(person.email);
      expect(shown.toLowerCase()).toContain(person.role);
      expect(shown).toMatch(i === 0 ? /\bactive\b/i : /\b(inactive|deactivated|not active)\b/i);
    }
    expect(page.text).toContain(boss.email);
    expect(formFor(page.html, 'deactivate', people[0]!.id), 'an active person can be deactivated').toBeDefined();
    expect(formFor(page.html, 'role', people[0]!.id), 'and their role changed').toBeDefined();
    expect(formFor(page.html, 'reactivate', people[1]!.id), 'an inactive person can be reactivated').toBeDefined();
  }, 60_000);

  test('criterion 1: / links to /staff for owners only', async () => {
    const home = async (as: Staff) => (await send(w, '/', undefined, { token: as.token })).html;
    expect(await home(boss)).toContain('href="/staff"');
    for (const role of ['viewer', 'approver']) expect(await home(await member(w, role))).not.toContain('href="/staff"');
  }, 60_000);

  test('the message on the page never comes from the address', async () => {
    const page = await staffPage(w, boss.token, '/staff?message=SENTINELinjected%3Cb%3E');
    expect(page.text).not.toContain('SENTINELinjected');
  });
});

describe('criterion 2: who may see /staff', () => {
  test('criterion 2: signed out goes to /sign-in', async () => {
    const reply = await send(w, '/staff');
    expect([303, 307]).toContain(reply.status);
    expect(new URL(reply.location, w.origin).pathname).toBe('/sign-in');
    expect(reply.html).not.toContain(boss.email);
  });

  test.each(['viewer', 'approver'])('criterion 2: a %s goes to /?message=forbidden and sees no staff details', async (role) => {
    const who = await member(w, role);
    const reply = await send(w, '/staff', undefined, { token: who.token });
    expect([303, 307]).toContain(reply.status);
    const to = new URL(reply.location, w.origin);
    expect(to.pathname + to.search).toBe('/?message=forbidden');
    for (const secret of [boss.email, boss.name]) expect(reply.html).not.toContain(secret);
  }, 60_000);
});

describe('criterion 3: refused requests', () => {
  async function attempts() {
    const target = await addPerson(w.stack.owner, 'viewer');
    return [
      await form.add(`New${tag()}`, `new-${tag()}@${DOMAIN}`, 'viewer'),
      await form.role(target.id, 'owner'),
      await form.active(target.id, false),
    ];
  }
  async function refused(status: number, options: { token?: string; origin?: string | null }) {
    const all = await attempts();
    const before = await state();
    for (const fields of all) expect((await send(w, '/staff/change', fields, options)).status).toBe(status);
    expect(await state()).toBe(before);
  }

  test('criterion 3: signed out is 401', () => refused(401, {}), 60_000);

  test.each(['viewer', 'approver'])('criterion 3: a %s is 403', async (role) => {
    await refused(403, { token: (await member(w, role)).token });
  }, 60_000);

  test.each([
    ['missing', () => null],
    ["another site's", () => 'https://evil.example'],
    ['"null"', () => 'null'],
    ['a look-alike', () => `${w.origin}.evil.example`],
  ])('criterion 3: an Origin that is %s is 403, even for an owner', async (_what, origin) => {
    await refused(403, { token: boss.token, origin: origin() });
  }, 60_000);

  test('criterion 3: a GET changes nothing', async () => {
    const all = await attempts();
    const before = await state();
    for (const fields of all) {
      const reply = await send(w, `/staff/change?${new URLSearchParams(fields)}`, undefined, { token: boss.token });
      expect(reply.status).toBeGreaterThanOrEqual(300);
      expect(reply.status).toBeLessThan(500);
    }
    expect(await state()).toBe(before);
  }, 60_000);
});

describe('criterion 4: adding a person', () => {
  test.each(['viewer', 'approver', 'owner'])('criterion 4: an owner adds a %s, stored trimmed and lower case, who can sign in', async (role) => {
    const local = `Added.${tag()}`;
    const email = `${local.toLowerCase()}@${DOMAIN}`;
    const name = `Added${tag()}`;
    const { page } = await message(await post(await form.add(name, `  ${local}@${DOMAIN.toUpperCase()}  `, role)));
    expect(page.text).toContain(email);
    const id = await idOf(email);
    expect(await row(id)).toBe(`${name}|${email}|${role}|t`);
    await signedIn(w.app, w.provider, { id, email, name, role, account: { sub: `sub-${tag()}`, email, email_verified: true } });
  }, 60_000);

  test('criterion 4: a name of exactly 100 characters is accepted', async () => {
    const email = `long-${tag()}@${DOMAIN}`;
    await message(await post(await form.add('n'.repeat(100), email, 'viewer')));
    expect(await idOf(email)).not.toBe('');
  }, 60_000);
});

describe('criterion 5: refused input', () => {
  const good = () => `ok-${tag()}@${DOMAIN}`;

  test.each<[string, string, () => string, string]>([
    ['an empty name', '', good, 'viewer'],
    ['a name of only spaces', '    ', good, 'viewer'],
    ['a name of 101 characters', 'n'.repeat(101), good, 'viewer'],
    ['a huge name', 'n'.repeat(100_000), good, 'viewer'],
    ['an empty email', 'N', () => '', 'viewer'],
    ['an email with no @', 'N', () => 'not-an-email', 'viewer'],
    ['an email with two @', 'N', () => `a@b@${DOMAIN}`, 'viewer'],
    ['an email with a space', 'N', () => `a b@${DOMAIN}`, 'viewer'],
    ['another domain', 'N', () => `x-${tag()}@example.com`, 'viewer'],
    ['a subdomain', 'N', () => `x-${tag()}@sub.${DOMAIN}`, 'viewer'],
    ['a look-alike domain', 'N', () => `x-${tag()}@not${DOMAIN}`, 'viewer'],
    ['an unknown role', 'N', good, 'admin'],
    ['an empty role', 'N', good, ''],
  ])('criterion 5: adding with %s is refused with a message', async (_what, name, email, role) => {
    await refusedWithMessage(await form.add(name, email(), role));
  }, 60_000);

  test.each([
    ['as it is', (e: string) => e],
    ['in capitals', (e: string) => e.toUpperCase()],
    ['with spaces', (e: string) => ` ${e} `],
  ])('criterion 5: an email already added, %s, is refused and the row stays', async (_what, shape) => {
    const there = await addPerson(w.stack.owner, 'approver', {});
    const before = await row(there.id);
    await refusedWithMessage(await form.add('Somebody else', shape(there.email), 'owner'));
    expect(await row(there.id)).toBe(before);
  }, 60_000);

  test('criterion 5: an unknown role for an existing person is refused', async () => {
    const there = await addPerson(w.stack.owner, 'viewer');
    await refusedWithMessage(await form.role(there.id, 'admin'));
  }, 60_000);

  test.each([
    ['malformed', 'not-a-uuid'],
    ['unknown', randomUUID()],
    ['empty', ''],
    ['an injection', "' or '1'='1"],
    ['very long', 'a'.repeat(5_000)],
  ])('criterion 5: a person id that is %s is refused for every change', async (_what, id) => {
    for (const fields of [await form.role(id, 'approver'), await form.active(id, false), await form.active(id, true)]) {
      await refusedWithMessage(fields);
    }
  }, 60_000);

  test('criterion 5: an unknown action is refused', async () => {
    const target = await addPerson(w.stack.owner, 'viewer');
    const names = await form.actionFields();
    const fields = await form.role(target.id, 'owner');
    const sent: [string, string][] = names.length
      ? fields.map(([n, v]) => [n, names.includes(n) ? 'delete' : v])
      : [...fields, ['action', 'delete']];
    await refusedWithMessage(sent);
  }, 60_000);

  test('criterion 5: an empty request is refused', async () => {
    await refusedWithMessage([]);
  });
});

describe('criterion 6: when a change applies', () => {
  test('criterion 6: a role change applies on the next request, both ways', async () => {
    const who = await member(w, 'viewer');
    const see = async () => (await send(w, '/staff', undefined, { token: who.token })).status;
    expect(await see()).not.toBe(200);
    await message(await post(await form.role(who.id, 'owner')));
    expect(await see()).toBe(200);
    await message(await post(await form.role(who.id, 'approver')));
    expect(await see()).not.toBe(200);
    expect(await sessionCount(w.stack.owner, who.id), 'a role change keeps the session').toBe(1);
  }, 60_000);

  test('criterion 6: deactivating ends sessions at once; reactivating allows sign-in but revives none', async () => {
    const who = await member(w, 'approver');
    await signedIn(w.app, w.provider, who);
    expect(await sessionCount(w.stack.owner, who.id)).toBe(2);
    await message(await post(await form.active(who.id, false)));
    expect(await sessionCount(w.stack.owner, who.id)).toBe(0);
    const home = () => send(w, '/', undefined, { token: who.token });
    expect(new URL((await home()).location, w.origin).pathname).toBe('/sign-in');
    const refused = await new Browser(w.app).signIn(w.provider, who.account);
    expect(refused.session).toEqual([]);
    await message(await post(await form.active(who.id, true)));
    expect(new URL((await home()).location, w.origin).pathname).toBe('/sign-in');
    await signedIn(w.app, w.provider, who);
  }, 60_000);
});

describe('criterion 7: the audit row', () => {
  const by = async (id: string, count: number) => {
    const rows = await audits(id);
    expect(rows).toHaveLength(count);
    const last = rows.at(-1)!;
    expect(last.detail.by).toBe(boss.id);
    return last;
  };

  test('criterion 7: add, role, deactivate and reactivate each write one row naming the owner and no one else', async () => {
    await onlyOwners(boss);
    const name = `Audited${tag()}`;
    const email = `audited-${tag()}@${DOMAIN}`;
    await message(await post(await form.add(name, email, 'viewer')));
    const id = await idOf(email);
    const rows = [await by(id, 1)];
    await message(await post(await form.role(id, 'approver')));
    rows.push(await by(id, 2));
    expect(rows[1]!.detail).toMatchObject({
      fields: ['role'], old_role: 'viewer', new_role: 'approver', old_active: true, new_active: true,
      login: decodeURIComponent(new URL(w.stack.urls.web).username),
    });
    await message(await post(await form.active(id, false)));
    rows.push(await by(id, 3));
    await message(await post(await form.active(id, true)));
    rows.push(await by(id, 4));
    for (const secret of [name, email, boss.name, boss.email]) expect(JSON.stringify(rows).toLowerCase()).not.toContain(secret.toLowerCase());
  }, 60_000);

  test('criterion 7: an actor id sent in the form is ignored', async () => {
    const other = await addPerson(w.stack.owner, 'owner');
    const target = await addPerson(w.stack.owner, 'viewer');
    const forged: [string, string][] = ['by', 'actor', 'actorId', 'actor_id', 'rmp.actor', 'userId'].map((n) => [n, other.id]);
    const fields = await form.role(target.id, 'approver');
    await message(await post([...fields, ...forged.filter(([n]) => !fields.some(([name]) => name === n))]));
    expect((await audits(target.id)).at(-1)!.detail.by).toBe(boss.id);
  }, 60_000);

  test('criterion 9: a sign-in after page changes does not inherit their by', async () => {
    for (let i = 0; i < 3; i += 1) {
      const target = await addPerson(w.stack.owner, 'viewer');
      await message(await post(await form.role(target.id, 'approver')));
      const next = await member(w);
      expect((await audits(next.id)).at(-1)!.detail.by ?? null).toBeNull();
    }
  }, 90_000);
});

describe('criterion 8: repeats', () => {
  test.each(['one after the other', 'at the same moment'])('criterion 8: each change sent twice %s writes one audit row', async (how) => {
    const twice = async (fields: [string, string][]) => {
      const replies =
        how === 'at the same moment' ? await Promise.all([post(fields), post(fields)]) : [await post(fields), await post(fields)];
      for (const reply of replies) expect(reply.status, reply.text).toBe(303);
    };
    const email = `twice-${tag()}@${DOMAIN}`;
    await twice(await form.add('Twice', email, 'viewer'));
    const id = await idOf(email);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await audits(id)).toHaveLength(1);
    await twice(await form.role(id, 'approver'));
    expect(await audits(id)).toHaveLength(2);
    await twice(await form.active(id, false));
    expect(await audits(id)).toHaveLength(3);
    expect(await row(id)).toBe(`Twice|${email}|approver|f`);
    await twice(await form.active(id, true));
    expect(await audits(id)).toHaveLength(4);
    expect(await row(id)).toBe(`Twice|${email}|approver|t`);
  }, 90_000);
});

describe('criterion 10: the last active owner, from the page', () => {
  test.each(['deactivate', 'approver', 'viewer'])('criterion 10: %s on the last owner is refused with a plain message', async (change) => {
    await onlyOwners(boss);
    await addPerson(w.stack.owner, 'owner', { active: false });
    const fields = change === 'deactivate' ? await form.active(boss.id, false) : await form.role(boss.id, change);
    const { page } = await refusedWithMessage(fields);
    expect(page.text).toMatch(/(at least one|last)[^.]*owner/i);
    expect(page.text).not.toMatch(/prisma|P0001|invocation|ConnectorError/i);
  }, 60_000);
});

describe('criterion 11: two owners at once, from the page', () => {
  test.each(['removing each other', 'both stepping down'])('criterion 11: two owners %s leave one', async (how) => {
    for (let i = 0; i < 4; i += 1) {
      const a = await member(w, 'owner');
      const b = await member(w, 'owner');
      await onlyOwners(a, b);
      const each = how === 'removing each other';
      const replies = await Promise.all([
        post(each ? await form.active(b.id, false) : await form.role(a.id, 'viewer'), a),
        post(each ? await form.active(a.id, false) : await form.role(b.id, 'viewer'), b),
      ]);
      expect(await activeOwners()).toBe(1);
      // The loser may be refused by the database (303 or 403) or, if it came late, by the role check.
      for (const reply of replies) expect([303, 401, 403]).toContain(reply.status);
      await onlyOwners(boss);
    }
  }, 120_000);
});

describe('criterion 12: an owner changing themselves', () => {
  test.each(['lower', 'deactivate'])('criterion 12: an owner may %s themselves while another remains', async (how) => {
    const me = await member(w, 'owner');
    await onlyOwners(boss, me);
    const reply = await post(how === 'lower' ? await form.role(me.id, 'viewer') : await form.active(me.id, false), me);
    expect(reply.status, reply.text).toBe(303);
    expect(await query(`select role, active from users where id = '${me.id}'`)).toBe(how === 'lower' ? 'viewer|t' : 'owner|f');
    const next = await send(w, '/staff', undefined, { token: me.token });
    const to = new URL(next.location, w.origin);
    expect(to.pathname + to.search).toBe(how === 'lower' ? '/?message=forbidden' : '/sign-in');
  }, 60_000);
});

/** Runs `held` in a transaction that stays open for `seconds`, and `during` while it does. */
async function whileHeld<T>(held: string, seconds: number, during: () => Promise<T>) {
  const holder = sql(w.stack.owner, `begin; ${held}; select pg_sleep(${seconds}); commit`);
  holder.catch(() => {});
  for (let i = 0; ; i += 1) {
    if ((await query(`select count(*) from pg_stat_activity where datname = current_database() and wait_event = 'PgSleep'`)) !== '0') break;
    expect(i, 'the holding transaction started').toBeLessThan(100);
    await sleep(50);
  }
  const result = await during();
  await holder;
  return result;
}

describe('criterion 13: the owner is removed between the role check and the write', () => {
  test.each([
    ['deactivated', 'active = false'],
    ['lowered', "role = 'viewer'"],
  ])('criterion 13: an owner %s in that gap has the write refused with 403', async (_what, set) => {
    for (const kind of ['role', 'add'] as const) {
      const me = await member(w, 'owner');
      await onlyOwners(boss, me);
      const target = await addPerson(w.stack.owner, 'viewer');
      const email = `gap-${tag()}@${DOMAIN}`;
      const fields = kind === 'role' ? await form.role(target.id, 'approver') : await form.add('Gap', email, 'viewer');
      // Not yet committed, so the role check still sees an owner; the write has to wait and then look again.
      // Under the 1.5 s limit the app puts on a query.
      const reply = await whileHeld(`update users set ${set} where id = '${me.id}'`, 1, () => post(fields, me));
      expect(reply.status, reply.text).toBe(403);
      expect(reply.ms, 'the request was waiting on the open change').toBeGreaterThan(300);
      expect(await row(target.id)).toContain('|viewer|t');
      expect(await idOf(email)).toBe('');
      expect(await audits(target.id)).toHaveLength(1);
    }
  }, 90_000);
});

// Last in the file, because they disturb the database.
describe('criterion 14: the database stops answering', () => {
  const unsure = (reply: Answer) => {
    expect(reply.status, reply.text).toBe(503);
    expect(reply.ms).toBeLessThan(10_000);
    expect(reply.text).toMatch(/check[^.]*list|list[^.]*check/i);
    expect(reply.text).not.toMatch(/prisma|postgres(ql)?:\/\/|invocation/i);
  };
  const quiet = (...secrets: string[]) => {
    for (const secret of secrets) expect(w.app.proc.output().toLowerCase()).not.toContain(secret.toLowerCase());
  };

  test.each([
    ['during the write', 'lock table users in exclusive mode'],
    ['during the role check', 'lock table users in access exclusive mode'],
  ])('criterion 14: a database that hangs %s gives 503, with no retry', async (_when, lock) => {
    await onlyOwners(boss);
    const name = `Hung${tag()}`;
    const email = `hung-${tag()}@${DOMAIN}`;
    const fields = await form.add(name, email, 'viewer');
    const reply = await whileHeld(lock, 12, () => post(fields));
    unsure(reply);
    await sleep(1_000);
    const id = await idOf(email);
    if (id) expect(await audits(id), 'written once at most').toHaveLength(1);
    quiet(name, email, boss.name, boss.email);
  }, 90_000);

  test('criterion 14: a database that is down, so checkRole throws, gives 503', async () => {
    await onlyOwners(boss);
    const name = `Down${tag()}`;
    const email = `down-${tag()}@${DOMAIN}`;
    const fields = await form.add(name, email, 'viewer');
    let reply: Answer;
    try {
      await sql(SERVER_URL, `alter database ${w.stack.dev} allow_connections false`);
      await sql(SERVER_URL, `select pg_terminate_backend(pid) from pg_stat_activity where datname = '${w.stack.dev}'`);
      reply = await post(fields);
    } finally {
      await sql(SERVER_URL, `alter database ${w.stack.dev} allow_connections true`);
    }
    unsure(reply);
    await sleep(1_000);
    expect(await idOf(email), 'nothing retried once the database was back').toBe('');
    quiet(name, email, boss.name, boss.email);
  }, 60_000);
});
