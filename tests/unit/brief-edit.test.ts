import { expect, test } from 'vitest';
import { readEdit, type EditBase } from '../../src/clients/brief';
import { fromCents, toCents } from '../../src/clients/money';

const answers = { business: { website: 'https://bakery.example' }, budget: { currency: 'CAD' } };
const base: EditBase = {
  currency: 'CAD',
  brief: { ...answers, sources: { 'business.website': 'client' } },
  suggestions: [{ field: 'brand.languages', value: [' English ', '', 'French'] }],
};
const read = (brief: object, version: unknown = 1) => readEdit({ version, brief: { ...answers, ...brief } }, base);

test('a suggestion is compared after trimming, and an untouched answer keeps its source', () => {
  expect(read({ brand: { languages: ['English', 'French'] } })).toHaveProperty('brief.sources', {
    'business.website': 'client',
    'brand.languages': 'website',
  });
});

test('[] is kept only where it says none', () => {
  const got = read({ brand: { avoid: [], languages: [] }, rules: { banned_claims: ['  '] } });
  expect('brief' in got && got.brief.brand).toEqual({ avoid: [] });
  expect(got).not.toHaveProperty('brief.rules');
});

test('a version the database cannot hold is refused', () => {
  for (const version of [0, 1.5, '1', 2 ** 31, undefined]) {
    expect(read({}, version ?? null)).toHaveProperty(['fields', 'version']);
  }
});

test('saved amounts read back as the same cents', () => {
  for (const cents of [0, 7, 1250, 2_147_483_647]) expect(toCents(fromCents(cents))).toBe(cents);
});
