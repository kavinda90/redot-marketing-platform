import { describe, expect, test } from 'vitest';
import { isEmail, readChange, refusal } from '../../src/staff';

const read = (fields: Record<string, string>) => readChange(new Map(Object.entries(fields)), 'redot.global');
const id = '00000000-0000-4000-8000-000000000001';

describe('readChange', () => {
  test('trims, and lower-cases the email', () => {
    expect(read({ change: 'add', name: ' Ann ', email: ' Ann@Redot.Global ', role: 'viewer' })).toEqual({
      action: 'add', name: 'Ann', email: 'ann@redot.global', role: 'viewer',
    });
  });

  test('refuses a NUL, which the database cannot store', () => {
    expect(read({ change: 'add', name: 'a\0b', email: 'a@redot.global', role: 'viewer' })).toBe('name');
    expect(read({ change: 'add', name: 'a', email: 'a\0@redot.global', role: 'viewer' })).toBe('email');
  });

  test('takes only a wanted end state, never a toggle', () => {
    expect(read({ change: 'active', id, active: 'false' })).toEqual({ action: 'active', id, active: false });
    expect(read({ change: 'active', id })).toBe('action');
    expect(read({ change: 'active', id, active: 'toggle' })).toBe('action');
  });
});

test('an email longer than an address can be is refused', () => {
  expect(isEmail(`${'a'.repeat(250)}@redot.global`)).toBe(false);
});

test("only the database's own staff refusals are recognised", () => {
  expect(refusal(new Error('x: there must be at least one active owner'))).toBe('last_owner');
  expect(refusal(new Error('Query read timeout'))).toBeUndefined();
  expect(refusal('there must be at least one active owner')).toBeUndefined();
});
