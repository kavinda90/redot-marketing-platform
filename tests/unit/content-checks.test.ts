import { describe, expect, test } from 'vitest';
import { draftProblems, type Draft, type DraftChannel } from '../../src/agents/content-checks';
import { currencies } from '../../src/clients/brief';

const KNOWN = ['Boxes cost $1,200 or 47,99 €, 15% off. Offer until 2027-05-09.', 'https://www.bakery.test/Menu'];
const check = (over: Partial<Draft>, channel: DraftChannel = 'facebook') =>
  draftProblems(channel, { text: 'Bread.', facts: [], needs_from_client: [], ...over }, KNOWN, ['Cures anything']);

describe('prices and percentages', () => {
  test.each(['$1200', '1 200 $', '47,99 €', '€47.99', '15 percent', '15 per cent', 'CAD 1,200.00', '2 pounds of rye'])(
    '%j is accepted',
    (text) => expect(check({ text })).toEqual([]),
  );

  test.each(['99$', '99 dollars', 'USD 99', '99 CAD', '10-15%', '$15–99', '$9', '5 %', 'CA$2027'])('%j is a problem', (text) => {
    expect(check({ text })).toHaveLength(1);
  });
});

test('every currency the app accepts is caught by its code, before or after the number', () => {
  const missed = currencies().flatMap((code) => [`${code} 99`, `99 ${code}`].filter((text) => check({ text }).length !== 1));
  expect(missed).toEqual([]);
});

test.each(['kr 99', 'kr. 99', '99 KR', '99 ZŁ', '99 Pour Cent', '99 pourcent', '99 por cien', '99 PROZENT', 'ein 99-prozentiger Rabatt'])(
  '%j is a problem',
  (text) => expect(check({ text })).toHaveLength(1),
);

test('codes that are English words leave ordinary text alone', () => {
  expect(check({ text: 'Try 3 loaves, all 5 kinds, our top 10. 2 pour centuries.' })).toEqual([]);
});

describe('HTML', () => {
  test.each(['<img/src=x onerror=alert(1)>', '<img/src=https://a.test/x>', '<svg\nonload=alert(1)>', '<a title="<" href=x>', '<svg:script>', '</p >'])(
    '%j is a tag',
    (tag) => expect(check({ body: `Bread ${tag} today` }, 'blog').join('\n')).toContain('HTML tag'),
  );

  test('a Markdown autolink and a less-than sign are not tags', () => {
    expect(check({ body: 'See <https://www.bakery.test/Menu>. Baked < 1 hour ago.\n\n> Warm' }, 'blog')).toEqual([]);
  });
});

describe('web addresses', () => {
  test.each(['www.bakery.test/Menu', 'See (https://WWW.bakery.test/Menu/).', 'Read [menu][m].\n\n[m]: https://www.bakery.test/Menu'])(
    '%j is accepted',
    (body) => expect(check({ body }, 'blog')).toEqual([]),
  );

  test.each(['Visit elsewhere.com/free today', '[Order](URL)', '[Order](/free)', 'https://www.bakery.test/menu'])(
    '%j is a problem',
    (body) => expect(check({ body }, 'blog')).toHaveLength(1),
  );
});

test('hashtags written in the text count, and one listed twice does not', () => {
  expect(check({ text: 'We are #1. #a #b #c', hashtags: ['#a', '#b', '#c'] })).toEqual([]);
  expect(check({ text: '#d', hashtags: ['#a #b #c'] })).toHaveLength(1);
});

test('notes to staff are not checked as published text', () => {
  expect(check({ needs_from_client: ['May we say it cures anything, for $99? [ask]'] })).toEqual([]);
});

test('a missing space after a sentence is not a web address, and capitals do not hide one', () => {
  expect(check({ body: 'Fresh bread today.We bake daily, e.g. rye.' }, 'blog')).toEqual([]);
  expect(check({ body: 'Visit ELSEWHERE.DE or Elsewhere.Com today' }, 'blog')).toHaveLength(2);
});

test('an address with an unlisted ending is named when it has a path', () => {
  expect(check({ body: 'See elsewhere.limited/offer' }, 'blog')).toHaveLength(1);
});

test('a banned claim is found in code marks, a reference link or a link target', () => {
  for (const body of ['It `cures` anything.', 'It [cures][m] anything.\n\n[m]: https://www.bakery.test/Menu']) {
    expect(check({ body }, 'blog')).toEqual(['Banned claim: "Cures anything".']);
  }
  const problems = draftProblems('blog', { body: '[Why](https://a.test/best-bread)', facts: [], needs_from_client: [] }, ['https://a.test/best-bread'], ['best-bread']);
  expect(problems).toEqual(['Banned claim: "best-bread".']);
});

test('a known address with non-English letters is accepted, also with decomposed accents', () => {
  for (const host of ['bäckerei.de', 'café-rosé.com'.normalize('NFD')]) {
    expect(draftProblems('blog', { body: `Visit ${host} today`, facts: [], needs_from_client: [] }, [`https://${host}`], [])).toEqual([]);
  }
});

describe('ranges in words and text after a link target', () => {
  const check = (body: string, claims: string[] = []) =>
    draftProblems('blog', { body, facts: [], needs_from_client: [] }, ['Up to 50%. https://bakery.test'], claims).join('\n');

  test.each(['10 à 50 %', 'de 10 a 50%', 'entre 10 et 50 %', 'zwischen 10 und 50 Prozent', '10 bis 50 Prozent'])(
    'names the lower number: %s',
    (range) => expect(check(range)).toContain('10'),
  );

  test('"and" alone does not make a range', () => {
    expect(check('Buy 2 and 50% is yours')).toBe('');
  });

  test('checks the title of a reference link', () => {
    expect(check('[Order][1]\n\n[1]: https://bakery.test "Now $99"')).toContain('99');
  });

  test('a link title does not split a banned claim', () => {
    expect(check('Our bread [cures](https://bakery.test "Order") anything.', ['cures anything'])).toContain('cures anything');
  });
});

describe('numbers in short forms and addresses next to punctuation', () => {
  const problems = (body: string, known: string) =>
    draftProblems('blog', { body, facts: [], needs_from_client: [] }, [known], []);

  test.each([
    ['Win $12k today', 'The prize is $12,000.'],
    ['Win $12,000 today', 'The prize is $12k.'],
    ['Win €1.2 million today', 'The prize is 1.2 Mio €.'],
    ['Only 1.299,- € today', 'It costs 1299 €.'],
    ['It costs $5. Walk 5km.', 'A 5 km walk, $5.'],
    ['See https://bakery.test/menu–today', 'https://bakery.test/menu'],
    ['See bakery.test/menu„ now', 'https://bakery.test/menu'],
  ])('accepts %j when known is %j', (body, known) => {
    expect(problems(body, known)).toEqual([]);
  });

  test.each(['12 Mio €', '€12bn', '12 thousand dollars', '12 millones de euros'])('names the unknown %s', (price) => {
    expect(problems(`Win ${price}`, 'A box is $12.').join()).toContain('12');
  });
});

test.each(["CHF 1'999", '1’999 Franken', '€1‘999.50', '99 FRANCS', '99 złotych', '99 kronor', '99 rupees', '99 pounds sterling'])(
  'names the unknown price %s',
  (price) => expect(check({ text: `A box is ${price} today` })).toHaveLength(1),
);

test('a price grouped with apostrophes is the same number however it is grouped', () => {
  const known = ["A box costs CHF 1'999."];
  expect(draftProblems('facebook', { text: 'Only 1’999 francs, or CHF 1999', facts: [], needs_from_client: [] }, known, [])).toEqual([]);
});

test.each(['Rs. 99', 'Rs 99', 'Rs 1,999/-', 'RS 99', 'RM99', 'R99', 'R 99', '99 Kč', '99 lei', 'Fr. 99', '99 Fr.', '99 usd', '99 lkr'])(
  'names the unknown price in the local form %s',
  (price) => expect(check({ text: `A box is ${price} today` })).toHaveLength(1),
);

test('lower-case codes that are words, and R or Fr away from a number, are ordinary text', () => {
  expect(check({ text: 'Add 2 cup of flour, 1 mop, 3 pen. R and D, Fr and Sa, ER 24.' })).toEqual([]);
});

describe('price ranges in words', () => {
  const problems = (text: string, known: string) =>
    draftProblems('facebook', { text, facts: [], needs_from_client: [] }, [known], []);

  test.each(['$47 to 99', 'between $47 and 99', 'from 99 to $120', 'CHF 47 bis 99', 'zwischen € 47 und 99', '$47 up to 99 dollars'])(
    'names the unknown end of %s',
    (text) => expect(problems(text, 'Boxes are $47 or $120.').join()).toContain('99'),
  );

  test.each(['$47 to $120', 'between $47 and 120', '$47 and 2 loaves', '$47 to 2nd Street'])('accepts %s', (text) => {
    expect(problems(text, 'Boxes are $47 or $120.')).toEqual([]);
  });
});
