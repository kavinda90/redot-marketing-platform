import { describe, expect, test } from 'vitest';
import { missingAnswers, readSubmission } from '../../src/clients/brief';
import { toCents } from '../../src/clients/money';

test('amounts become cents without floating point', () => {
  expect(['0', '12.5', '0.29', '1234.56', '-1'].map(toCents)).toEqual([0, 1250, 29, 123456, -100]);
  expect(['1,50', '1.234', '1e3', 'ten'].map(toCents)).toEqual(['1,50', '1.234', '1e3', 'ten']);
});

test('commas are accepted only as thousands separators', () => {
  expect(['1,500', '-1,500', '21,474,836.47'].map(toCents)).toEqual([150000, -150000, 2_147_483_647]);
  const refused = ['0,500', '-0,500', '12,34,567', '1500,000', `-${'9'.repeat(400)}`];
  expect(refused.map(toCents)).toEqual(refused);
});

const request = (brief: object) => ({
  submissionId: '00000000-0000-4000-8000-000000000000',
  name: 'Bakery',
  timezone: 'UTC',
  brief: { business: { website: 'https://bakery.example' }, budget: { currency: 'CAD' }, ...brief },
});

describe('draft brief', () => {
  test('a message names a list item by the place it was sent in', () => {
    const read = readSubmission(request({ offers: [null, {}, { valid_until: '2027-02-30' }] }));
    expect(Object.keys('fields' in read ? read.fields : {})).toEqual(['brief.offers.2.valid_until']);
  });

  test('an object or list where one answer belongs is refused, however deep', () => {
    const deep: unknown = JSON.parse('['.repeat(100_000) + ']'.repeat(100_000));
    const read = readSubmission(request({ budget: { currency: deep, monthly_ads_cents: deep }, channels: { available: [{ a: 1 }] } }));
    expect(Object.keys('fields' in read ? read.fields : {}).sort()).toEqual(
      ['brief.budget.currency', 'brief.budget.monthly_ads_cents', 'brief.channels.available.0'],
    );
  });

  test('each answer inside an empty section is named as missing', () => {
    const missing = missingAnswers({ rules: { regulated_industry: true } });
    expect(missing).toEqual(expect.arrayContaining(['goal.deadline', 'audience.0.who', 'offers.0.name', 'rules.industry_rules']));
    expect(missing).not.toContain('rules.regulated_industry');
  });
});
