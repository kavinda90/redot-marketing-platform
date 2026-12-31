import { expect, test } from 'vitest';
import { config } from '../../src/agents/config';
import { PLANNING_AGENTS } from '../../src/agents/planning';
import { readFields } from '../../src/clients/planning';
import { PLANNING_OPTIONS, readStatus } from '../../src/planning-queue';

test('the job may run longer than the longest planning run', () => {
  // Each call is tried twice. The strategists run together; the lead may be asked twice.
  const call = (agent: string) => (2 * config.agents[agent]!.timeoutMs) / 1000;
  const strategists = PLANNING_AGENTS.filter((agent) => agent.endsWith('-strategist') && agent !== 'lead-strategist');
  const longest = Math.max(...strategists.map(call)) + 2 * call('lead-strategist') + call('critic');
  expect(PLANNING_OPTIONS.expireInSeconds).toBeGreaterThan(longest);
});

test('an unfinished job from before the newest decision says nothing, and still blocks another', () => {
  const createdOn = new Date('2026-01-01T00:00:00Z');
  const later = new Date('2026-01-02T00:00:00Z');
  expect(readStatus({ state: 'active', createdOn }, later)).toEqual({ state: 'earlier' });
  expect(readStatus({ state: 'failed', createdOn }, later)).toBeUndefined();
  expect(readStatus({ state: 'active', createdOn: later }, createdOn)).toEqual({ state: 'running' });
  expect(readStatus({ state: 'cancelled', createdOn })).toEqual({ state: 'failed', reason: 'something went wrong while planning' });
});

test('form fields are exactly the ones asked for, once each', () => {
  const request = '0b0b0b0b-0000-4000-8000-000000000001';
  expect(readFields(`request=${request}&version=2`, ['request', 'version'])).toEqual({ request, version: '2' });
  expect(readFields(`request=${request}&request=${request}`, ['request'])).toBeNull();
  expect(readFields(`request=${request}&__proto__=1`, ['request'])).toBeNull();
  expect(readFields(`request=${request}&version=1e3`, ['request', 'version'])).toBeNull();
});
