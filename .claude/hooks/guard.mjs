// Keeps each dev agent inside its own files and blocks a few dangerous commands.
// This catches mistakes early. It is not a sandbox: a shell command can still
// write files. The board checks the changed files again before it commits, and
// branch protection on GitHub is the last line.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

const PROTECTED = ['.claude/', '.github/', '.env', 'secrets/', 'docs/policy.md'];

const ROLES = {
  planner: { allow: ['docs/specs/'], deny: [] },
  designer: { allow: ['docs/specs/', 'docs/design.md'], deny: [] },
  tester: { allow: ['tests/'], deny: ['tests/guard.', 'tests/factory.'] },
  builder: { deny: ['tests/acceptance/', 'tests/guard.', 'tests/factory.', 'docs/specs/', 'docs/design.md', 'factory/'] },
  reviewer: { allow: [], deny: [] },
};

const COMMANDS = [
  [/\bgh\s+pr\s+merge\b/, 'Only a human merges pull requests.'],
  [/\bgit\s+push\b[^;&|]*(\s--force\b|\s--force-with-lease\b|\s-f\b|\s\+\S)/, 'No force pushes.'],
  [/\bgit\s+push\b[^;&|]*[\s:\/](main|master)(?=\s|$|[;&|])/, 'Push a branch and open a pull request instead.'],
  [/--no-verify\b/, 'Do not skip checks.'],
  [/(^|[\s'"\/=<])\.env(?!\.example)(\.\w+)?(?=$|[\s'";|&)])/, 'Do not read or write .env files.'],
  [/\b(vercel\b.*--prod|fly\s+deploy|npm\s+run\s+deploy)\b/, 'Only a human deploys.'],
];

function repoRoot(file) {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dir === dirname(dir)) return null;
  }
}

const startsWithAny = (path, list) => list.some((p) => path.startsWith(p));

// path is relative to the repo root. The board uses this too.
export function whyBlocked(agent, relativePath) {
  // Lower-cased because macOS file names are not case-sensitive.
  const path = relativePath.split('\\').join('/').toLowerCase();
  const role = ROLES[agent];
  if (path !== '.env.example' && startsWithAny(path, PROTECTED)) return `${path} is changed by a human only.`;
  if (role?.allow && !startsWithAny(path, role.allow)) return `${agent} may not write ${path}.`;
  if (role && startsWithAny(path, role.deny)) return `${agent} may not write ${path}.`;
  return null;
}

export function check(input) {
  const { tool_name: tool, tool_input: args = {}, agent_type: agent, cwd } = input;

  if (tool === 'Bash') {
    const hit = COMMANDS.find(([pattern]) => pattern.test(args.command ?? ''));
    return hit ? hit[1] : null;
  }

  const target = args.file_path ?? args.notebook_path;
  if (!target) return 'No file path given.';
  const file = isAbsolute(target) ? resolve(target) : resolve(cwd ?? process.cwd(), target);
  const root = repoRoot(file);
  if (!root) return ROLES[agent] ? `${agent} may only write inside the repo.` : null;
  return whyBlocked(agent, relative(root, file));
}

if (process.argv[1]?.endsWith('guard.mjs')) {
  let reason;
  try {
    reason = check(JSON.parse(readFileSync(0, 'utf8')));
  } catch (error) {
    reason = `Guard could not read the request: ${error.message}`;
  }
  if (reason) {
    console.error(`Blocked: ${reason}`);
    process.exit(2); // 2 is the exit code that blocks a tool call
  }
}
