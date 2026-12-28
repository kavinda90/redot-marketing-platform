import { describe, expect, test } from 'vitest';
import { agreed } from '../../src/clients/objections';
import { planState } from '../../src/clients/plans';
import { readDecision } from '../../src/policy/plan-decision';

test('a blank note is no note, and a note is trimmed', () => {
  expect(readDecision({ decision: 'approve', note: '  ' })).toEqual({ decision: 'approve', note: null });
  expect(readDecision({ decision: 'reject', note: ' no \n' })).toEqual({ decision: 'reject', note: 'no' });
});

test('a rejected plan was sent back unless it is the newest of an ended campaign', () => {
  expect(planState('rejected', true, 'done')).toBe('rejected');
  expect(planState('rejected', false, 'done')).toBe('sent back');
  expect(planState('rejected', true, 'planning')).toBe('sent back');
});

describe('matching runs', () => {
  const none = { rewrite: false, output: { problems: [] } };

  test('no match cannot be read', () => {
    expect(agreed([])).toBeNull();
  });

  test('a lead run without its critic run makes the whole reading unreadable', () => {
    expect(agreed([none, { rewrite: false, output: null }])).toBeNull();
  });

  test('a reading of the version and one of the draft disagree', () => {
    expect(agreed([none, none])).toEqual({ read: 'version', objections: [] });
    expect(agreed([none, { ...none, rewrite: true }])).toBeNull();
  });
});
