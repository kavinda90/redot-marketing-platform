import { describe, expect, test } from 'vitest';
import { invalidAnswers } from '../../src/clients/brief';

describe('invalidAnswers', () => {
  test('leaves out answers that are only missing', () => {
    expect(invalidAnswers({})).toEqual([]);
    expect(invalidAnswers({ rules: { banned_claims: [], regulated_industry: true } })).toEqual([]);
  });

  test('names each path the schema does not accept, once', () => {
    const brief = { channels: { available: ['tiktok'] }, brand: { voice: 7, extra: 'a', other: 'b' } };
    expect(invalidAnswers(brief).sort()).toEqual(['brand', 'brand.voice', 'channels.available.0']);
  });
});
