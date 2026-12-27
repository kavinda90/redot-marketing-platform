// The automatic checks on a campaign plan that its schema cannot make. Pure code: the limits come from planning.ts.
export const MAX_DAYS = 92;

export interface Limits {
  /** What the brief lists. Each is used by the plan or named as left out. */
  available_channels: string[];
  allowed_channels: string[];
  channels_left_out: { channel: string; why: string }[];
  /** Today in the client's timezone. */
  earliest_start: string;
  latest_end: string;
  max_days: number;
  /** The lower of the brief's budget and the monthly spending limit, and the daily limit. Both 0 without ads. */
  ads: { monthly_cents: number; daily_cents: number };
  approvals_per_week: number;
  emails_per_week: number;
  /** Whether the brief gives past results or a current value. */
  has_history: boolean;
}

/** The parts of a schema-valid plan that are checked. */
export interface Plan {
  starts_on: string;
  ends_on: string;
  target: { low: number; high: number; confidence: string };
  themes: { name: string }[];
  channels: { channel: string; ads_cents: number }[];
  channels_left_out?: { channel: string }[];
  total_ads_cents: number;
  calendar: { date: string; channel: string; theme: string }[];
  evidence: { claim: string; basis: string }[];
  stop_or_change_if: { check_on: string }[];
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** The date of the Monday that starts the date's week. */
function monday(date: string) {
  const day = dayNumber(date);
  // Day 0, 1 January 1970, was a Thursday.
  return new Date((day - ((day + 3) % 7)) * 86_400_000).toISOString().slice(0, 10);
}

/** What is wrong with the plan, one message for each broken rule and item. */
export function planProblems(plan: Plan, limits: Limits): string[] {
  const problems: string[] = [];
  const listed = plan.channels.map((c) => c.channel);

  for (const channel of new Set(listed)) {
    if (!limits.allowed_channels.includes(channel)) problems.push(`Channel ${channel} is not allowed.`);
    if (listed.indexOf(channel) !== listed.lastIndexOf(channel)) problems.push(`Channel ${channel} is listed more than once.`);
  }
  const leftOut = (plan.channels_left_out ?? []).map((c) => c.channel);
  for (const channel of limits.available_channels) {
    if (!listed.includes(channel) && !leftOut.includes(channel)) {
      problems.push(`Channel ${channel} is available but neither used nor listed in channels_left_out.`);
    }
  }

  const sum = plan.channels.reduce((n, c) => n + c.ads_cents, 0);
  if (sum !== plan.total_ads_cents) {
    problems.push(`Channel budgets add up to ${sum} cents, but total_ads_cents is ${plan.total_ads_cents}.`);
  }
  for (const c of plan.channels) {
    if (c.channel !== 'meta_ads' && c.ads_cents > 0) problems.push(`Channel ${c.channel} cannot have an ads budget.`);
  }

  const { starts_on: start, ends_on: end } = plan;
  const days = Math.max(0, dayNumber(end) - dayNumber(start) + 1);
  const most = Math.min(Math.floor((limits.ads.monthly_cents * days) / 31), limits.ads.daily_cents * days);
  if (plan.total_ads_cents > most) {
    problems.push(`total_ads_cents is ${plan.total_ads_cents}, over the budget limit of ${most} for ${days} days.`);
  }

  if (start < limits.earliest_start) problems.push(`starts_on ${start} is before today, ${limits.earliest_start}.`);
  if (end < start) problems.push(`ends_on ${end} is before starts_on ${start}.`);
  if (end > limits.latest_end) problems.push(`ends_on ${end} is after the goal's deadline, ${limits.latest_end}.`);
  if (days > limits.max_days) problems.push(`The campaign lasts ${days} days; the most is ${limits.max_days}.`);
  const outside = (date: string) => date < start || date > end;

  const themes = plan.themes.map((t) => t.name);
  const weeks = new Map<string, { items: number; emails: number }>();
  for (const item of plan.calendar) {
    const name = `Calendar item on ${item.date} (${item.channel})`;
    if (outside(item.date)) problems.push(`${name} is outside the campaign dates.`);
    if (!listed.includes(item.channel)) problems.push(`${name} uses a channel the plan does not list.`);
    if (!themes.includes(item.theme)) problems.push(`${name} uses the theme "${item.theme}", which the plan does not list.`);
    const key = monday(item.date);
    const week = weeks.get(key) ?? { items: 0, emails: 0 };
    week.items += 1;
    if (item.channel === 'email') week.emails += 1;
    weeks.set(key, week);
  }
  for (const [start_of_week, { items, emails }] of weeks) {
    if (items > limits.approvals_per_week) {
      problems.push(`The week of ${start_of_week} has ${items} calendar items; approvals allow ${limits.approvals_per_week}.`);
    }
    if (emails > limits.emails_per_week) {
      problems.push(`The week of ${start_of_week} has ${emails} emails; the client's limit is ${limits.emails_per_week}.`);
    }
  }
  for (const { check_on } of plan.stop_or_change_if) {
    if (outside(check_on)) problems.push(`check_on ${check_on} is outside the campaign dates.`);
  }

  for (const { claim, basis } of plan.evidence) {
    if (basis === 'source') problems.push(`Evidence "${claim}" is marked source, but no agent has read a source.`);
  }
  const { low, high, confidence } = plan.target;
  if (!limits.has_history && confidence !== 'low') {
    problems.push(`Target confidence is ${confidence}; with no past results or current value it must be low.`);
  }
  if (low > high) problems.push(`Target low ${low} is above high ${high}.`);
  return problems;
}
