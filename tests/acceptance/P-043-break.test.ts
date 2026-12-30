// P-043, trying to break it: a role taken away mid-confirm, and saved answers of odd shapes.
/* eslint-disable @typescript-eslint/no-explicit-any -- briefs here are deliberately wrong in shape */
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { sql, until } from './P-001-helpers';
import { closeWorld, page, world, type World } from './P-003-helpers';
import { addPerson, signedIn } from './P-033-helpers';
import { addVersion, client } from './P-040-helpers';
import { audits, briefId, rows, sendConfirm } from './P-043-helpers';

let w: World;
beforeAll(async () => {
  w = await world('p043break');
}, 500_000);
afterAll(() => closeWorld(w), 60_000);

describe('criterion 9: the role is lost while the confirm is under way', () => {
  test.each([
    ['is made a viewer', "role = 'viewer'"],
    ['is deactivated', 'active = false'],
  ])('criterion 9: a person who %s just before the write gets 403, not 503', async (_what, change) => {
    const { id } = await client(w);
    const brief = await briefId(w, id);
    const person = await addPerson(w.stack.owner, 'approver');
    const { token } = await signedIn(w.app, w.provider, person);

    // Hold the briefs: the request passes both role checks' first statements and waits to read the brief.
    const holder = spawn('psql', [w.stack.owner, '-Xq', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'ignore', 'ignore'] });
    try {
      holder.stdin.write(`set application_name = 'p043late';\nbegin;\nlock table client_briefs in access exclusive mode;\n`);
      const seen = (where: string) => async () => Boolean(await sql(w.stack.owner, `select 1 from pg_stat_activity where datname = current_database() and ${where} limit 1`));
      await until('the lock', 10_000, seen(`application_name = 'p043late' and state = 'idle in transaction'`));
      const pending = sendConfirm(w, id, { briefId: brief }, { token });
      await until('the confirm to wait for the briefs', 10_000, seen(`wait_event_type = 'Lock'`));
      // If the confirm holds the person's row, this waits for it, which is fine too: the change then comes after.
      holder.stdin.end(`set lock_timeout = '200ms';\nsavepoint s;\nupdate users set ${change} where id = '${person.id}';\ncommit;\n`);
      const closed = new Promise((resolve) => holder.on('close', resolve));
      const reply = await pending;
      await closed;
      const changed = await sql(w.stack.owner, `select count(*) from users where id = '${person.id}' and ${change}`);
      if (changed === '1') {
        expect(reply.status, reply.text).toBe(403);
        expect((await rows(w, id))[0]!.confirmed_by).toBeNull();
        expect(await audits(w.stack.owner, id)).toHaveLength(0);
      } else {
        // The role could not be taken away until the confirm was over.
        expect(reply.status, reply.text).toBe(200);
      }
    } finally {
      holder.kill('SIGKILL');
    }
  }, 60_000);
});

describe('criterion 7: saved answers of odd shapes', () => {
  const cases: [string, (brief: any) => void][] = [
    ['text where a section belongs', (b) => (b.business = 'bakery')],
    ['text where a list of sections belongs', (b) => (b.audience = 'everyone')],
    ['null sections', (b) => ((b.goal = null), (b.offers = null))],
    ['an empty list of audiences', (b) => (b.audience = [])],
    ['unknown fields at every level', (b) => ((b.zzz = 1), (b.brand.zzz = 1), (b.audience[0].zzz = 1))],
    ['a bad source', (b) => (b.sources = { 'brand.voice': 'guess' })],
    ['a huge list of bad channels', (b) => (b.channels.available = Array.from({ length: 2_000 }, (_, i) => `c${i}`))],
  ];
  test.each(cases)('criterion 7: %s: the page still opens with no button, and confirming gets 400', async (_what, edit) => {
    const { id, data } = await client(w);
    const bad: any = structuredClone(data);
    edit(bad);
    await addVersion(w, id, 2, bad);
    const { status, html, text } = await page(w, `/clients/${id}`, 'approver');
    expect(status).toBe(200);
    expect(html).not.toMatch(/<button[^>]*>\s*Confirm brief/i);
    expect(text).toContain('Complete the brief before confirming it.');
    // The panel this item changed, up to the next one. The record below it is older code.
    const panel = text.slice(text.indexOf('Missing required answers'), text.indexOf('Suggestions'));
    expect(panel).not.toMatch(/brief\.|zzz|channels\.available/);
    const reply = await sendConfirm(w, id, { briefId: await briefId(w, id, 2) });
    expect(reply.status, reply.text.slice(0, 500)).toBe(400);
    expect(await audits(w.stack.owner, id)).toHaveLength(0);
  }, 60_000);
});
