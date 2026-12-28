import { expect, test } from 'vitest';
import { progress } from '../../src/clients/brief';

const counts = (brief: Record<string, unknown>) => {
  const { answered, total } = progress(brief);
  return [answered, total];
};
const minimal = { business: { website: 'https://bakery.example' }, budget: { currency: 'CAD' } };

test('only required answers are counted, and sources are not answers', () => {
  expect(counts({ ...minimal, sources: { 'business.website': 'client' } })).toEqual([2, 20]);
  expect(counts({ ...minimal, business: { ...minimal.business, competitors: ['Other'] } })).toEqual([2, 20]);
});

test('an answer "none" counts, and a second group adds its two questions', () => {
  expect(counts({ ...minimal, brand: { avoid: [] } })).toEqual([3, 20]);
  expect(counts({ ...minimal, audience: [{ who: 'Families' }, { who: 'Cafes' }] })).toEqual([4, 22]);
});

test('industry rules count only for a regulated industry', () => {
  expect(counts({ ...minimal, rules: { regulated_industry: true } })).toEqual([3, 21]);
  expect(counts({ ...minimal, rules: { regulated_industry: false, industry_rules: ['No claims'] } })).toEqual([3, 20]);
});
