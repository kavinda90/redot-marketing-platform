// Decides what needs a human. Plain code, so an agent cannot talk its way past it.
const RISKY = [
  [/^src\/(policy|executor|connectors)\//, 'touches approvals or outside platforms'],
  [/^db\//, 'changes the database'],
  [/(auth|login|session|consent|secret|credential|billing|permission)/i, 'touches sign-in, consent or credentials'],
  [/^(package(-lock)?\.json|\.npmrc)$/, 'adds or changes packages or scripts'],
  [/^(\.github|\.claude|factory|scripts)\//, 'changes how the work itself is checked'],
  [/^(CLAUDE\.md|docs\/(policy|spec|strategists)\.md|tests\/(guard|factory)\.test\.mjs)$/, 'changes the rules'],
];
const MAX_LINES = 400;
export const IDEA_FLAGS = {
  outside_scope: 'is outside the version 1 scope',
  new_cost: 'adds a new cost or paid service',
  changes_policy: 'changes what needs approval',
  sensitive: 'touches money, consent, credentials or client data',
};

export function riskyFiles(files) {
  const reasons = new Set();
  for (const file of files) for (const [pattern, why] of RISKY) if (pattern.test(file)) reasons.add(why);
  return [...reasons];
}

export function specNeedsYou(plan) {
  const reasons = riskyFiles(plan.files);
  if (plan.risk === 'high' && !reasons.length) reasons.push('the planner marked it high risk');
  if (plan.questions.length) reasons.push('the planner has questions for you');
  return reasons;
}

export function mergeNeedsYou({ files, lines, removedTests, risk, autoMerge }) {
  const reasons = riskyFiles(files);
  if (risk === 'high' && !reasons.length) reasons.push('the plan was high risk');
  if (removedTests) reasons.push('tests were removed');
  if (lines > MAX_LINES) reasons.push(`it is large: ${lines} changed lines`);
  if (!autoMerge && !reasons.length) reasons.push('automatic merging is off');
  return reasons;
}

export const ideaNeedsYou = (idea) => idea.flags.map((flag) => IDEA_FLAGS[flag]).filter(Boolean);

// Work that changes what people see also goes through the designer. A folder counts, because plans may name one.
export const showsScreen = (files) => files.some((file) => /^src\/(app|components)\//.test(file) && !/^src\/app\/(api|auth)\//.test(file)
  && (/\.(tsx|css)$/.test(file) || !/\.\w+$/.test(file)));
