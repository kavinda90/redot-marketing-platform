import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { check } from '../.claude/hooks/guard.mjs';

const repo = mkdtempSync(join(tmpdir(), 'guard-'));
mkdirSync(join(repo, '.git'));

const write = (agent, path) =>
  check({ tool_name: 'Write', agent_type: agent, cwd: repo, tool_input: { file_path: join(repo, path) } });
const bash = (command) => check({ tool_name: 'Bash', cwd: repo, tool_input: { command } });

test('each agent can write its own files', () => {
  assert.equal(write('planner', 'docs/specs/P-001.md'), null);
  assert.equal(write('tester', 'tests/acceptance/P-001.test.ts'), null);
  assert.equal(write('designer', 'docs/specs/P-001.md'), null);
  assert.equal(write('designer', 'docs/design.md'), null);
  assert.equal(write('builder', 'src/policy/index.ts'), null);
  assert.equal(write('builder', 'tests/unit/a.test.ts'), null);
  assert.equal(write(undefined, 'factory/board.html'), null);
});

test('no agent can write another agent\'s files', () => {
  assert.ok(write('planner', 'src/index.ts'));
  assert.ok(write('tester', 'src/index.ts'));
  assert.ok(write('builder', 'tests/acceptance/P-001.test.ts'));
  assert.ok(write('builder', 'Tests/Acceptance/P-001.test.ts'));
  assert.ok(write('builder', 'src/../tests/acceptance/x.test.ts'));
  assert.ok(write('reviewer', 'src/index.ts'));
  assert.ok(write('designer', 'src/app/page.tsx'));
  assert.ok(write('designer', 'docs/spec.md'));
  assert.ok(write('builder', 'docs/design.md'));
  assert.ok(write('builder', 'factory/rules.mjs'));
  assert.ok(write('tester', 'tests/factory.test.mjs'));
});

test('protected files are blocked for everyone', () => {
  for (const agent of ['planner', 'designer', 'tester', 'builder', 'reviewer', undefined]) {
    for (const path of ['.claude/settings.json', '.github/workflows/ci.yml', 'docs/policy.md', '.env', '.env.local']) {
      assert.ok(write(agent, path), `${agent} ${path}`);
    }
  }
  assert.equal(write('builder', '.env.example'), null);
});

test('dangerous commands are blocked', () => {
  for (const command of [
    'gh pr merge 4 --squash',
    'git push origin main',
    'git push origin HEAD:main',
    'git push origin HEAD:refs/heads/main',
    'git push --force origin P-001-x',
    'git push origin +P-001-x',
    'git commit --no-verify -m x',
    'cat .env',
    'cat ./.env.local',
    'npm run deploy',
  ]) assert.ok(bash(command), command);
});

test('normal commands are allowed', () => {
  for (const command of [
    'npm run check',
    'git push -u origin P-001-main-layout',
    'git diff main...HEAD',
    'git checkout main && git pull',
    'cat .env.example',
    'node -e "console.log(process.env.HOME)"',
  ]) assert.equal(bash(command), null, command);
});

test('the script exits 2 to block, and also on unreadable input', () => {
  const script = fileURLToPath(new URL('../.claude/hooks/guard.mjs', import.meta.url));
  const run = (input) => spawnSync('node', [script], { input }).status;
  assert.equal(run(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'gh pr merge 1' } })), 2);
  assert.equal(run('not json'), 2);
  assert.equal(run(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } })), 0);
});
