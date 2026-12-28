import { describe, expect, test } from 'vitest';
import { planProblems, type Limits, type Plan } from '../../src/agents/plan-checks';

const limits: Limits = {
  available_channels: ['facebook'],
  allowed_channels: ['facebook'],
  channels_left_out: [],
  earliest_start: '2026-12-01',
  latest_end: '2027-06-30',
  max_days: 92,
  ads: { monthly_cents: 0, daily_cents: 0 },
  approvals_per_week: 1,
  emails_per_week: 2,
  has_history: false,
};
const item = (date: string) => ({ date, channel: 'facebook', theme: 'Bread' });
const plan = (over: Partial<Plan> = {}): Plan => ({
  starts_on: '2026-12-28',
  ends_on: '2027-01-10',
  target: { low: 1, high: 2, confidence: 'low' },
  themes: [{ name: 'Bread' }],
  channels: [{ channel: 'facebook', ads_cents: 0 }],
  total_ads_cents: 0,
  calendar: [item('2027-01-03'), item('2027-01-04')],
  evidence: [{ claim: 'c', basis: 'client' }],
  stop_or_change_if: [{ check_on: '2027-01-05' }],
  ...over,
});

describe('planProblems', () => {
  test('a week runs from Monday to Sunday across a new year', () => {
    expect(planProblems(plan(), limits)).toEqual([]);
    expect(planProblems(plan({ calendar: [item('2026-12-28'), item('2027-01-03')] }), limits)).toEqual([
      expect.stringContaining('week of 2026-12-28'),
    ]);
  });

  test('every broken rule gives its own message', () => {
    const broken = plan({ target: { low: 3, high: 2, confidence: 'high' }, total_ads_cents: 1 });
    // Budgets that do not add up, over the budget, confidence, and low above high.
    expect(planProblems(broken, limits)).toHaveLength(4);
  });
});
