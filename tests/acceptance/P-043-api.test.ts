// P-043 criteria 2 to 10 and 14: the confirm route, over HTTP against the built app and a real database.
/* eslint-disable @typescript-eslint/no-explicit-any -- briefs here are deliberately wrong in shape */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sleep, sql, until } from './P-001-helpers';
import { closeWorld, fullBrief, minimal, page, world, type World } from './P-003-helpers';
import { addPerson, signedIn } from './P-033-helpers';
import { addVersion, answersOf, client, everyBrief, send, versions } from './P-040-helpers';
import { audits, breakAudit, briefId, confirmedCount, holding, rows, sendConfirm } from './P-043-helpers';

let w: World;
beforeAll(async () => {
  w = await world('p043api');
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

/** A client with a complete, unconfirmed version 1. */
async function ready(over = {}) {
  const made = await client(w, over);
  return { ...made, brief: await briefId(w, made.id) };
}

const state = async () => `${await everyBrief(w)} ${await confirmedCount(w)}`;

/** The request must be refused, with no brief changed and no audit row written. */
async function refused(id: string, body: unknown, status: number, options = {}) {
  const before = await state();
  const reply = await sendConfirm(w, id, body, options);
  expect(reply.status, reply.text.slice(0, 500)).toBe(status);
  expect(await state()).toBe(before);
  return reply;
}

async function confirms(id: string, brief: string, version = 1, options = {}) {
  const reply = await sendConfirm(w, id, { briefId: brief }, options);
  expect(reply.status, reply.text.slice(0, 500)).toBe(200);
  expect(reply.json).toEqual({ version });
  return reply;
}

describe('criteria 2 and 3: confirming', () => {
  test.each(['approver', 'owner'] as const)('criterion 2: an %s sets who and when on that version only, and nothing else', async (as) => {
    const { id, data } = await ready();
    await addVersion(w, id, 2, data);
    const before = await rows(w, id);
    const began = Date.now();
    await confirms(id, before[1]!.id, 2, { as });
    const after = await rows(w, id);
    expect(after[0]).toEqual(before[0]);
    expect(after[1]).toEqual({ ...before[1], confirmed_by: w.staff[as].person.id, confirmed_at: after[1]!.confirmed_at });
    expect(Math.abs(Date.parse(after[1]!.confirmed_at!) - began)).toBeLessThan(60_000);
  });

  test('criterion 3: one audit row: the client, the brief id and only who', async () => {
    const { id, brief } = await ready();
    await confirms(id, brief);
    expect(await audits(w.stack.owner, id)).toMatchObject([{ client_id: id, subject: brief }]);
    expect((await audits(w.stack.owner, id))[0]!.detail).toEqual({ by: w.staff.approver.person.id });
  });
});

describe('criterion 4: confirming the same version again', () => {
  test('criterion 4: in sequence and by another approver, the first person and time stay', async () => {
    const { id, brief } = await ready();
    await confirms(id, brief);
    const first = await rows(w, id);
    for (const as of ['approver', 'owner'] as const) {
      const reply = await sendConfirm(w, id, { briefId: brief }, { as });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ version: 1, alreadyConfirmed: true });
    }
    expect(await rows(w, id)).toEqual(first);
    expect(await audits(w.stack.owner, id)).toHaveLength(1);
  });

  test('criterion 4: at once, one confirms and the rest are told it already was', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { id, brief } = await ready();
      const people = ['approver', 'owner'] as const;
      const replies = await Promise.all(Array.from({ length: 6 }, (_, i) => sendConfirm(w, id, { briefId: brief }, { as: people[i % 2] })));
      expect(replies.map((r) => r.status), replies.map((r) => r.text).join()).toEqual(Array(6).fill(200));
      const firsts = replies.flatMap((r, i) => (r.json.alreadyConfirmed ? [] : [people[i % 2]!]));
      expect(firsts).toHaveLength(1);
      expect((await rows(w, id))[0]!.confirmed_by).toBe(w.staff[firsts[0]!].person.id);
      expect(await audits(w.stack.owner, id)).toHaveLength(1);
    }
  }, 60_000);

  test('criterion 4: a brief confirmed while incomplete still answers that it already is', async () => {
    const { id } = await ready();
    await addVersion(w, id, 2, {});
    await sql(w.stack.owner, `update client_briefs set confirmed_by = '${w.staff.owner.person.id}', confirmed_at = now() where client_id = '${id}' and version = 2`);
    const reply = await refused(id, { briefId: await briefId(w, id, 2) }, 200);
    expect(reply.json).toEqual({ version: 2, alreadyConfirmed: true });
  });
});

describe('criterion 5: a newer version exists', () => {
  test('criterion 5: the reply is 409 and says the brief has changed', async () => {
    const { id, brief, data } = await ready();
    const edited: any = answersOf(data);
    edited.brand.voice = 'Newer';
    expect((await send(w, id, { version: 1, brief: edited })).status).toBe(201);
    const reply = await refused(id, { briefId: brief }, 409);
    expect(reply.json.message).toMatch(/changed/i);
    await confirms(id, await briefId(w, id, 2), 2);
  });
});

describe('criterion 6: unknown or foreign ids', () => {
  test('criterion 6: a foreign brief id and an unknown one get the same 404', async () => {
    const mine = await ready();
    const theirs = await ready();
    const foreign = await refused(mine.id, { briefId: theirs.brief }, 404);
    const unknown = await refused(mine.id, { briefId: randomUUID() }, 404);
    expect(foreign.json.message).toBeTruthy();
    expect(foreign.text).toBe(unknown.text);
    // An older foreign version is not found either, rather than stale.
    await addVersion(w, theirs.id, 2, theirs.data);
    expect((await refused(mine.id, { briefId: theirs.brief }, 404)).text).toBe(unknown.text);
    await confirms(mine.id, mine.brief);
  });

  test('criterion 6: an unknown or malformed client id gets 404', async () => {
    const { id, brief } = await ready();
    for (const bad of [randomUUID(), 'not-an-id', '1', "'%20or%201=1--"]) {
      const reply = await refused(bad, { briefId: brief }, 404);
      expect(reply.json.message, bad).toBeTruthy();
    }
    await confirms(id, brief);
  });
});

describe('criterion 7: a brief that fails the schema', () => {
  const cases: [string, (b: any) => void, string[], string[]][] = [
    ['two missing answers', (b) => (delete b.goal.deadline, delete b.brand.voice), ['goal.deadline', 'brand.voice'], []],
    ['a missing section', (b) => delete b.capacity, ['capacity.approvals_per_week'], []],
    ['a regulated industry without rules', (b) => (b.rules.regulated_industry = true), ['rules.industry_rules'], []],
    ['an empty rule list for a regulated industry', (b) => (b.rules = { ...b.rules, regulated_industry: true, industry_rules: [] }), [], ['rules.industry_rules']],
    ['a wrong type', (b) => (b.brand.voice = 7), [], ['brand.voice']],
    ['an unknown channel', (b) => (b.channels.available = ['tiktok']), [], ['channels.available.0']],
    ['an impossible date', (b) => (b.goal.deadline = '2027-02-30'), [], ['goal.deadline']],
    ['both kinds', (b) => (delete b.brand.voice, (b.business.website = 'ftp://x.example')), ['brand.voice'], ['business.website']],
  ];
  test.each(cases)('criterion 7: %s gets 400 with the paths', async (_what, edit, missing, invalid) => {
    const { id, data } = await ready();
    const changed: any = structuredClone(data);
    edit(changed);
    await addVersion(w, id, 2, changed);
    const reply = await refused(id, { briefId: await briefId(w, id, 2) }, 400);
    expect(reply.json.message).toBeTruthy();
    expect(reply.json.missing ?? []).toEqual(expect.arrayContaining(missing));
    expect(reply.json.invalid ?? []).toEqual(expect.arrayContaining(invalid));
    if (!missing.length) expect(reply.json.missing ?? []).toEqual([]);
    if (!invalid.length) expect(reply.json.invalid ?? []).toEqual([]);
  });

  test('criterion 7: an empty brief and a barely started one are refused', async () => {
    const started = await ready({ brief: minimal().brief });
    const reply = await refused(started.id, { briefId: started.brief }, 400);
    expect(reply.json.missing).toEqual(expect.arrayContaining(['business.industry', 'goal.outcome', 'audience.0.who']));
    await addVersion(w, started.id, 2, {});
    await refused(started.id, { briefId: await briefId(w, started.id, 2) }, 400);
  });
});

describe('criterion 8: a save and a confirm at once', () => {
  test('criterion 8: exactly one wins, and a confirmed version has none after it', async () => {
    for (let round = 0; round < 12; round += 1) {
      const { id, brief, data } = await ready();
      const edited: any = answersOf(data);
      edited.brand.voice = 'Raced';
      const save = () => send(w, id, { version: 1, brief: edited }, { as: 'owner' });
      const confirm = () => sendConfirm(w, id, { briefId: brief });
      let saved, confirmed;
      if (round % 2) [saved, confirmed] = await Promise.all([save(), confirm()]);
      else [confirmed, saved] = await Promise.all([confirm(), save()]);
      const all = await versions(w, id);
      const said = `save ${saved.status} ${saved.text}; confirm ${confirmed.status} ${confirmed.text}`;
      if (saved.status === 201) {
        expect(confirmed.status, said).toBe(409);
        expect(all.map((v) => v.confirmed_by)).toEqual([null, null]);
      } else {
        expect([saved.status, confirmed.status], said).toEqual([409, 200]);
        expect(all.map((v) => v.confirmed_by)).toEqual([w.staff.approver.person.id]);
      }
    }
  }, 90_000);
});

describe('criterion 9: who may confirm, and what may be sent', () => {
  test.each([
    ['signed out', { as: null }, 401],
    ['a viewer', { as: 'viewer' as const }, 403],
    ['a missing Origin', { origin: null }, 403],
    ['a foreign Origin', { origin: 'https://evil.test' }, 403],
    ['no Content-Length', { length: 'omit' as const }, 411],
  ])('criterion 9: %s is refused', async (_what, options, status) => {
    const { id, brief } = await ready();
    await refused(id, { briefId: brief }, status, options);
    await confirms(id, brief);
  });

  test('criterion 9: a deactivated person gets 401', async () => {
    const { id, brief } = await ready();
    const person = await addPerson(w.stack.owner, 'approver');
    const { token } = await signedIn(w.app, w.provider, person);
    await sql(w.stack.owner, `update users set active = false where id = '${person.id}'`);
    await refused(id, { briefId: brief }, 401, { token });
  });

  test('criterion 9: over 1 MB gets 413', async () => {
    const { id, brief } = await ready();
    await refused(id, JSON.stringify({ briefId: brief }) + ' '.repeat(1_100_000), 413);
  });

  test('criterion 9: bad JSON, a bad briefId or any other field gets 400', async () => {
    const { id, brief } = await ready();
    const bodies: unknown[] = [
      '', '{"briefId":', 'null', '[]', `"${brief}"`, {}, { briefId: null }, { briefId: 7 }, { briefId: [brief] },
      { briefId: 'not-a-uuid' }, { briefId: `${brief}x` }, { briefId: `' or 1=1--` }, { briefId: 'a'.repeat(100_000) },
      { briefId: brief, version: 1 }, { briefId: brief, confirmed_by: w.staff.owner.person.id }, `{"briefId":"${brief}","__proto__":1}`,
    ];
    for (const body of bodies) {
      const reply = await refused(id, body, 400);
      expect(reply.json.message, JSON.stringify(body).slice(0, 100)).toBeTruthy();
    }
    await confirms(id, brief);
  }, 60_000);

  test.each([
    ['is made a viewer', "role = 'viewer'"],
    ['is deactivated', 'active = false'],
  ])('criterion 9: a person who %s after the first check gets 403', async (_what, change) => {
    const { id, brief } = await ready();
    const person = await addPerson(w.stack.owner, 'approver');
    const { token } = await signedIn(w.app, w.provider, person);
    const before = await state();

    // Hold the client row, let the request pass its first check and wait there, then take the role away.
    const holder = spawn('psql', [w.stack.owner, '-Xq', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'ignore', 'ignore'] });
    try {
      holder.stdin.write(`set application_name = 'p043role';\nbegin;\nselect 1 from clients where id = '${id}' for no key update;\n`);
      const seen = (where: string) => async () => Boolean(await sql(w.stack.owner, `select 1 from pg_stat_activity where datname = current_database() and ${where} limit 1`));
      await until('the lock', 10_000, seen(`application_name = 'p043role' and state = 'idle in transaction'`));
      const pending = sendConfirm(w, id, { briefId: brief }, { token });
      await until('the confirm to wait for the lock', 10_000, seen(`wait_event_type = 'Lock'`));
      holder.stdin.end(`update users set ${change} where id = '${person.id}';\ncommit;\n`);
      const reply = await pending;
      expect(reply.status, reply.text).toBe(403);
    } finally {
      holder.kill('SIGKILL');
    }
    expect(await state()).toBe(before);
  }, 60_000);
});

const MAYBE = /may have been confirmed/i;
const SAFE = /safe/i;

/** After a failure, repeating ends with one confirmation and one audit row. */
async function repeat(id: string, brief: string) {
  await sleep(2_000);
  const again = await sendConfirm(w, id, { briefId: brief });
  expect(again.status, again.text).toBe(200);
  await sendConfirm(w, id, { briefId: brief });
  expect((await rows(w, id))[0]!.confirmed_by).toBe(w.staff.approver.person.id);
  expect(await audits(w.stack.owner, id)).toHaveLength(1);
}

describe('criterion 10: the database fails', () => {
  test('criterion 10: a failed write gets 503, leaves nothing, and repeating works', async () => {
    const { id, brief } = await ready();
    await breakAudit(w, async () => {
      const reply = await refused(id, { briefId: brief }, 503);
      expect(reply.json.message).toMatch(MAYBE);
      expect(reply.json.message).toMatch(SAFE);
      expect(reply.text).not.toMatch(/broken|prisma|postgres|sourdough/i);
    });
    await repeat(id, brief);
  }, 60_000);

  test.each([
    ['the client row is locked', (id: string) => `select 1 from clients where id = '${id}' for no key update`],
    ['the update hangs', () => 'lock table client_briefs in exclusive mode'],
    ['the role check hangs', () => 'lock table sessions, users in access exclusive mode'],
  ])('criterion 10: when %s the reply is 503 within 10 seconds', async (_what, lock) => {
    const { id, brief } = await ready();
    const reply = await holding(w, lock(id), () => sendConfirm(w, id, { briefId: brief }));
    expect(reply.status, reply.text).toBe(503);
    expect(reply.ms).toBeLessThan(10_000);
    expect(reply.json.message).toMatch(MAYBE);
    expect(reply.json.message).toMatch(SAFE);
    await repeat(id, brief);
  }, 60_000);
});

describe('criterion 14: no answers leak and nothing is called', () => {
  test('criterion 14: logs, audit rows and error replies hold no brief answers', async () => {
    const answers: any = fullBrief('SENTINELanswer');
    answers.brand.voice = 'SENTINELvoice';
    const { id, brief, data } = await ready({ brief: answers });
    const bad: any = structuredClone(data);
    bad.channels.available = ['SENTINELchannel'];
    bad.brand.SENTINELfield = 'SENTINELvalue';
    delete bad.goal.metric;

    const texts: string[] = [];
    await breakAudit(w, async () => texts.push((await refused(id, { briefId: brief }, 503)).text));
    await addVersion(w, id, 2, bad);
    texts.push((await refused(id, { briefId: brief }, 409)).text);
    // The path of an unknown field may be named, so only the values are looked for.
    texts.push((await refused(id, { briefId: await briefId(w, id, 2) }, 400)).text.replaceAll('SENTINELfield', ''));
    texts.push((await refused(id, `{"briefId":"SENTINELbroken`, 400)).text);
    await addVersion(w, id, 3, data);
    await confirms(id, await briefId(w, id, 3), 3);
    texts.push(JSON.stringify(await audits(w.stack.owner, id)));
    for (const text of texts) expect(text).not.toMatch(/SENTINEL/i);
    await sleep(500);
    expect(w.app.proc.output()).not.toMatch(/SENTINEL(answer|voice|channel|value|broken|field)/i);
  }, 60_000);

  test('criterion 14: confirming makes no outside call', async () => {
    let connections = 0;
    const site = createServer((_req, res) => res.end('ok'));
    site.on('connection', () => (connections += 1));
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
    try {
      const answers = fullBrief();
      answers.business.website = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
      const { id, brief } = await ready({ brief: answers });
      await confirms(id, brief);
      await page(w, `/clients/${id}`);
      await sleep(1_000);
      expect(connections).toBe(0);
    } finally {
      site.close();
    }
  });
});
