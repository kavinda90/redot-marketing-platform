// Runs the real board and runner against a throwaway GitHub stand-in and
// stand-in agents, from request to merge.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { ideaNeedsYou, mergeNeedsYou, riskyFiles, showsScreen } from '../factory/rules.mjs';
import { createBoard } from '../factory/server.mjs';

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('fake'); process.exit(0); }
const role = args[args.indexOf('--agent') + 1];
const prompt = fs.readFileSync(0, 'utf8');
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ role, prompt, args, token: process.env.GH_TOKEN ?? null, key: process.env.ANTHROPIC_API_KEY ?? null, watchdog: process.env.CLAUDE_CODE_RETRY_WATCHDOG ?? null, cwd: process.cwd() }) + '\\n');
const id = (prompt.match(/docs\\/specs\\/([\\w-]+)\\.md/) || [])[1];
const write = (path, body) => { fs.mkdirSync(require('path').dirname(path), { recursive: true }); fs.writeFileSync(path, body); };
const has = (word) => { try { return fs.readFileSync('docs/specs/' + id + '.md', 'utf8').includes(word); } catch { return false; } };
const say = (event) => fs.writeSync(1, JSON.stringify(event) + '\\n');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (role === 'planner' && prompt.includes('HITSLIMIT')) {
  say({ type: 'system', subtype: 'api_retry', usage_limit: { resets_at: Math.ceil(Date.now() / 1000) + 2, rate_limit_type: 'five_hour' } });
  sleep(2500);
}
if (prompt.includes('PAIDUSAGE')) { say({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', isUsingOverage: true } }); sleep(20000); }
let out;
if (prompt.includes('Mode: ideas')) out = { ideas: [
  { title: 'Safe idea', details: 'd', flags: [] }, { title: 'Costly idea', details: 'd', flags: ['new_cost'] } ] };
else if (role === 'planner') {
  write('docs/specs/' + id + '.md', prompt);
  const risky = prompt.includes('RISKY');
  out = { goal: 'g', criteria: ['c'], files: [risky ? 'src/policy/limits.ts' : 'src/app/page.ts', ...prompt.includes('SCREEN') ? ['src/app/staff/page.tsx'] : []], risk: 'normal', questions: [], blocked_by: [], follow_ups: [] };
} else if (role === 'designer' && prompt.includes('Mode: plan')) {
  const file = 'docs/specs/' + id + '.md';
  write(file, (has('REWRITE') ? 'my own plan' : fs.readFileSync(file, 'utf8')) + '\\n## Screen design\\n\\nOne column.\\n');
  if (has('MEDDLE')) write('src/app/staff/page.tsx', 'x');
  out = { summary: 'designed', stuck: false, found: [] };
} else if (role === 'designer') {
  write('shot.png', 'x');
  const seen = process.env.FAKE_LOG + '-looked';
  out = { summary: 's', problems: has('UGLY') && !fs.existsSync(seen) ? ['The button is cut off'] : [], found: [] };
  fs.writeFileSync(seen, '');
}
else if (role === 'tester' && prompt.includes('Mode: write')) { write('tests/acceptance/' + id + '.test.ts', 'x'); out = { summary: 's', stuck: false, found: [] }; }
else if (role === 'builder') {
  if (has('CHEAT')) write('tests/acceptance/' + id + '.test.ts', 'weaker');
  write(has('SNEAKY') ? 'src/executor/x.ts' : 'src/app/' + id + '.ts', 'x' + Math.random());
  write('BROKEN', '1');
  if (!has('NEVERWORKS') && prompt.includes('Fix these') || !has('BROKEN') && !has('NEVERWORKS')) fs.rmSync('BROKEN');
  out = { summary: 'built', stuck: false, found: [] };
} else if (role === 'tester') out = { summary: 's', problems: [], found: [] };
else out = { verdict: 'APPROVE', must_fix: [], look_closely: ['a'], found: [] };
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: role + ' says hi' }] } }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.1, structured_output: out }));
`;
const FAKE_GH = `#!/usr/bin/env node
const fs = require('fs');
const { execFileSync } = require('child_process');
const args = process.argv.slice(2);
const file = process.env.FAKE_PRS;
const prs = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
const git = (...a) => execFileSync('git', ['--git-dir', process.env.FAKE_ORIGIN, ...a]).toString().trim();
const head = (pr) => git('rev-parse', 'refs/heads/' + pr.branch);
if (args[0] === 'auth') process.exit(0);
if (args[1] === 'create') {
  const url = 'https://github.example/pr/' + (Object.keys(prs).length + 1);
  prs[url] = { branch: args[args.indexOf('--head') + 1], state: 'OPEN' };
  console.log(url);
} else if (args[1] === 'view') {
  const pr = prs[args[2]];
  console.log(JSON.stringify({ state: pr.state, mergeable: 'MERGEABLE', headRefOid: pr.state === 'OPEN' ? head(pr) : '', statusCheckRollup: [{ conclusion: process.env.FAKE_CHECKS || 'SUCCESS' }] }));
} else if (args[1] === 'merge') {
  const pr = prs[args[2]];
  if (args[args.indexOf('--match-head-commit') + 1] !== head(pr)) process.exit(1);
  git('update-ref', 'refs/heads/main', head(pr));
  pr.state = 'MERGED';
}
fs.writeFileSync(file, JSON.stringify(prs));
`;

async function setup(t) {
  const base = mkdtempSync(join(tmpdir(), 'board-'));
  const [bin, root, origin] = ['bin', 'repo', 'origin.git'].map((name) => join(base, name));
  mkdirSync(bin); mkdirSync(root);
  for (const [name, body] of [['claude', FAKE_CLAUDE], ['gh', FAKE_GH]]) { writeFileSync(join(bin, name), body); chmodSync(join(bin, name), 0o755); }
  const saved = { ...process.env };
  Object.assign(process.env, {
    PATH: bin + delimiter + process.env.PATH, FAKE_LOG: join(base, 'calls'), FAKE_PRS: join(base, 'prs'), FAKE_ORIGIN: origin,
    GH_TOKEN: 'secret', DATABASE_URL: 'postgres://localhost/x_test',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  });
  const git = (...args) => execFileSync('git', args, { cwd: root }).toString().trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { check: 'test ! -e BROKEN' } }));
  writeFileSync(join(root, '.gitignore'), '.factory/\n');
  git('add', '-A'); git('commit', '-qm', 'start'); git('remote', 'add', 'origin', origin); git('push', '-q', 'origin', 'main');
  const board = createBoard({ root, pollMs: 20 });
  board.store.data.items = [];
  board.store.settings.autoIdeas = false;
  await new Promise((resolve) => board.server.listen(0, '127.0.0.1', resolve));
  const { port } = board.server.address();
  const call = async (name, body = {}, headers = { 'x-board': '1' }) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/${name}`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: response.status, ...(await response.json()) };
  };
  const until = async (label, condition) => {
    for (let i = 0; i < 600; i++) {
      if (condition()) return;
      if (board.runner.error) throw new Error(board.runner.error);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Timed out: ${label} ${JSON.stringify(board.store.items, null, 1)}`);
  };
  t.after(async () => {
    board.runner.stop(); await board.runner.looping; board.server.close(); board.server.closeAllConnections();
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  const add = async (title, details = '') => board.store.find((await call('request', { title, details })).id);
  const calls = () => readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { ...board, base, root, origin, port, call, until, add, calls, git };
}

test('rules pick out critical work', () => {
  assert.deepEqual(riskyFiles(['src/app/page.ts', 'tests/unit/a.test.ts']), []);
  for (const file of ['src/executor/run.ts', 'db/migrations/2.sql', 'src/app/login/page.ts', 'package.json', '.github/workflows/ci.yml', 'factory/rules.mjs', 'docs/policy.md']) assert.equal(riskyFiles([file]).length > 0, true, file);
  const safe = { files: ['src/app/page.ts'], lines: 10, removedTests: false, risk: 'normal', autoMerge: true };
  assert.deepEqual(mergeNeedsYou(safe), []);
  for (const change of [{ lines: 900 }, { removedTests: true }, { risk: 'high' }, { autoMerge: false }]) assert.equal(mergeNeedsYou({ ...safe, ...change }).length, 1);
  assert.deepEqual(ideaNeedsYou({ flags: [] }), []);
  assert.equal(ideaNeedsYou({ flags: ['new_cost'] }).length, 1);
});

test('low-risk request goes from the form to merged without a decision', async (t) => {
  const b = await setup(t);
  const item = await b.add('Nice page');
  await b.call('start');
  await b.until('done', () => item.status === 'done');
  assert.deepEqual(b.calls().map((c) => c.role), ['planner', 'tester', 'builder', 'tester', 'reviewer']);
  assert.ok(b.calls().every((c) => c.token === null), 'agents get no GitHub token');
  const { hooks } = JSON.parse(b.calls()[0].args[b.calls()[0].args.indexOf('--settings') + 1]);
  assert.ok(existsSync(hooks.PreToolUse[0].hooks[0].args[0]), 'the guard is passed to every agent');
  assert.ok(b.calls().every((c) => c.cwd.includes('.factory')), 'agents work outside your checkout');
  assert.match(execFileSync('git', ['--git-dir', b.origin, 'ls-tree', '-r', '--name-only', 'main']).toString(), new RegExp(`src/app/${item.id}.ts`));
  await b.until('worktree removed', () => !existsSync(join(b.root, '.factory/work', item.id)));
  assert.ok(Math.abs(item.cost - 0.5) < 1e-9);
});

test('only work that changes a screen counts as a screen', () => {
  for (const file of ['src/app/clients/page.tsx', 'src/app/globals.css', 'src/app/staff', 'src/app/clients/[id]/edit/', 'src/components/button.tsx']) assert.equal(showsScreen([file]), true, file);
  for (const file of ['src/app/api/clients/route.ts', 'src/app/auth/start/route.ts', 'src/app/api/', 'src/clients/save.ts', 'tests/unit/', 'docs/design.md']) assert.equal(showsScreen([file]), false, file);
});

test('screen work goes through the designer, who can send it back', async (t) => {
  const b = await setup(t);
  const item = await b.add('UGLY SCREEN');
  await b.call('start');
  await b.until('done', () => item.status === 'done');
  assert.deepEqual(b.calls().map((c) => c.role), ['planner', 'designer', 'tester', 'builder', 'designer', 'builder', 'designer', 'tester', 'reviewer']);
  assert.match(b.calls()[5].prompt, /The button is cut off/);
  const files = execFileSync('git', ['--git-dir', b.origin, 'ls-tree', '-r', '--name-only', 'main']).toString();
  assert.doesNotMatch(files, /shot\.png/, 'screenshots are never committed');
  assert.match(execFileSync('git', ['--git-dir', b.origin, 'show', `main:docs/specs/${item.id}.md`]).toString(), /## Screen design/);
});

test('the owner is asked about a critical screen once, with its design', async (t) => {
  const b = await setup(t);
  const item = await b.add('RISKY SCREEN');
  await b.call('start');
  await b.until('spec decision', () => item.decision?.type === 'spec');
  assert.match(item.spec, /## Screen design/);
  assert.deepEqual(b.calls().map((c) => c.role), ['planner', 'designer']);
});

for (const [title, reason] of [['REWRITE SCREEN', /outside its own section/], ['MEDDLE SCREEN', /may not touch/]]) {
  test(`the designer may not change the plan or the app: ${title}`, async (t) => {
    const b = await setup(t);
    const item = await b.add(title);
    await b.call('start');
    await b.until('stopped', () => item.decision?.type === 'failed');
    assert.match(item.decision.reasons[0], reason);
    assert.equal(item.stage, 'design');
    assert.equal(execFileSync('git', ['status', '--short'], { cwd: join(b.root, '.factory/work', item.id) }).toString(), '');
  });
}

test('critical work asks at the plan and again at the merge', async (t) => {
  const b = await setup(t);
  const item = await b.add('RISKY limits');
  await b.call('start');
  await b.until('spec decision', () => item.decision?.type === 'spec');
  const first = item.decision.id;
  assert.equal((await b.call('decide', { id: item.id, decision: first, answer: 'change', note: '' })).status, 400);
  await b.call('decide', { id: item.id, decision: first, answer: 'change', note: 'Use cents' });
  await b.until('new spec', () => item.decision && item.decision.id !== first);
  assert.match(b.calls().at(-1).prompt, /Use cents/);
  assert.equal((await b.call('decide', { id: item.id, decision: first, answer: 'approve' })).status, 400, 'an old screen cannot approve a new plan');
  await b.call('decide', { id: item.id, decision: item.decision.id, answer: 'approve' });
  await b.until('merge decision', () => item.decision?.type === 'merge');
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(item.status, 'needs_you');
  await b.call('decide', { id: item.id, decision: item.decision.id, answer: 'approve' });
  await b.until('done', () => item.status === 'done');
});

test('risky files that were not in the plan are caught before merging', async (t) => {
  const b = await setup(t);
  const item = await b.add('SNEAKY change');
  await b.call('start');
  await b.until('merge decision', () => item.decision?.type === 'merge');
  assert.match(item.decision.reasons.join(), /outside platforms/);
});

test('an agent that edits files it may not touch is stopped', async (t) => {
  const b = await setup(t);
  const item = await b.add('CHEAT');
  await b.call('start');
  await b.until('stuck', () => item.decision?.type === 'failed');
  assert.match(item.decision.reasons[0], /may not touch: tests\/acceptance/);
});

test('failing checks go back to the builder, at most twice', async (t) => {
  const b = await setup(t);
  const fixed = await b.add('BROKEN at first');
  await b.call('start');
  await b.until('done', () => fixed.status === 'done');
  assert.equal(fixed.rounds, 1);
  const never = await b.add('NEVERWORKS');
  await b.until('stuck', () => never.decision?.type === 'failed');
  assert.equal(b.calls().filter((c) => c.role === 'builder' && c.prompt.includes(never.id)).length, 3);
  await b.call('decide', { id: never.id, decision: never.decision.id, answer: 'drop' });
  await b.until('cleaned up', () => !existsSync(join(b.root, '.factory/work', never.id)));
});

test('nothing merges while GitHub checks fail', async (t) => {
  const b = await setup(t);
  process.env.FAKE_CHECKS = 'FAILURE';
  const item = await b.add('Nice page');
  await b.call('start');
  await b.until('stuck', () => item.decision?.type === 'failed');
  assert.match(item.decision.reasons[0], /Checks failed on GitHub/);
});

test('planner ideas join the backlog; critical ones ask first', async (t) => {
  const b = await setup(t);
  b.store.settings.dailyBudget = 100;
  await b.call('ideas');
  await b.until('ideas', () => b.store.items.length >= 2);
  const [safe, costly] = ['Safe idea', 'Costly idea'].map((title) => b.store.items.find((item) => item.title === title));
  assert.equal(costly.status, 'needs_you');
  await b.until('safe idea built', () => safe.status === 'done');
  assert.equal(costly.stage, null, 'not started before approval');
  const mine = await b.call('request', { title: 'Mine' });
  assert.equal(b.store.find(mine.id).source, 'you');
});

test('checkpoints hold later work, and the daily limit pauses the board', async (t) => {
  const b = await setup(t);
  b.store.add({ id: 'C-9', kind: 'checkpoint', title: 'ok?', source: 'plan' });
  const later = b.store.add({ title: 'Later', source: 'plan', after: ['C-9'] });
  await b.call('start');
  await b.until('checkpoint', () => b.store.find('C-9').decision);
  assert.equal(later.status, 'backlog');
  b.store.settings.dailyBudget = 0.15;
  await b.call('decide', { id: 'C-9', decision: b.store.find('C-9').decision.id, answer: 'approve' });
  await assert.rejects(b.until('limit', () => later.status === 'done'), /limit is reached/);
  assert.equal(b.runner.running, false);
  b.store.settings.dailyBudget = 100;
  await b.call('start');
  await b.until('resumes', () => later.status === 'done');
});

test('without a daily limit, a step waits for the subscription to reset and then continues', async (t) => {
  const b = await setup(t);
  process.env.ANTHROPIC_API_KEY = 'pay-per-use';
  await b.call('settings', { untilLimit: true, dailyBudget: 0.15 });
  b.runner.stepMinutes = 1.5 / 60; // shorter than the wait: waiting must not count as a stuck step
  const item = await b.add('HITSLIMIT');
  await b.call('start');
  await b.until('waiting', () => b.runner.waitingUntil > Date.now());
  await b.until('done', () => item.status === 'done');
  assert.equal(b.runner.waitingUntil, null);
  assert.equal(b.calls().filter((c) => c.role === 'planner').length, 1, 'the step is not started again');
  assert.ok(b.calls().every((c) => c.key === null && c.watchdog === '1'), 'agents wait on the subscription and get no pay-per-use key');
  assert.ok(b.store.spentToday() > 0.15);
});

test('without a daily limit, paid usage credits stop the board', async (t) => {
  const b = await setup(t);
  await b.call('settings', { untilLimit: true });
  const item = await b.add('PAIDUSAGE');
  await b.call('start');
  await assert.rejects(b.until('stopped', () => item.status === 'done'), /paid usage credits/);
  assert.equal(b.runner.running, false);
});

test('other websites cannot use the board', async (t) => {
  const b = await setup(t);
  assert.equal((await b.call('request', { title: 'x' }, {})).status, 403);
  const status = await new Promise((resolve) => httpRequest({ port: b.port, host: '127.0.0.1', path: '/api/state', headers: { host: 'evil.example' } }, (response) => { response.resume(); resolve(response.statusCode); }).end());
  assert.equal(status, 403);
});
