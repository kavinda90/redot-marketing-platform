// P-008 criterion 3: drafts that got past the checks, or were wrongly named by them.
import { describe, expect, test } from 'vitest';
import { draftProblems, type DraftChannel } from '../../src/agents/content-checks';

const check = (body: string, known: string[], channel: DraftChannel = 'blog') =>
  draftProblems(channel, { body, facts: [], needs_from_client: [] }, known, []);

describe('criterion 3: web addresses', () => {
  test.each(['bakery.co.uk', 'bakery.co.uk/menu', 'bakery.com.au'])(
    'criterion 3: a known address written without its scheme is accepted: %s',
    (url) => {
      expect(check(`Visit ${url} today`, [`https://${url}`])).toEqual([]);
    },
  );

  test.each(['bit.ly/free-bread', 'elsewhere.ai', 'elsewhere.de/offer', 'elsewhere.me'])(
    'criterion 3: an unknown address without a scheme is named: %s',
    (url) => {
      expect(check(`Visit ${url} today`, ['https://bakery.test']).join('\n')).toContain(url);
    },
  );
});

describe('criterion 3: prices and percentages', () => {
  test.each(['Save **99**% today', 'Only $**99** today', 'A 99-percent discount', 'A 99-dollar box', 'Only $.99 a roll'])(
    'criterion 3: an unknown number is named in %j',
    (body) => {
      expect(check(body, ['Bread.']).join('\n')).toContain('99');
    },
  );
});

describe('criterion 3: banned claims that read word for word', () => {
  const banned = (body: string, claim: string) =>
    draftProblems('blog', { body, facts: [], needs_from_client: [] }, ['Bread. https://bakery.test'], [claim]);

  test.each(['Our bread **cures** anything.', 'Our bread _cures_ anything.', 'Our bread [cures](https://bakery.test) anything.'])(
    'criterion 3: a banned claim split by Markdown is named: %j',
    (body) => {
      expect(banned(body, 'cures anything').join('\n')).toContain('cures anything');
    },
  );

  test.each([
    ['We’re the best bakery.', "we're the best"],
    ["We're the best bakery.", 'we’re the best'],
  ])('criterion 3: a curly apostrophe does not hide a banned claim: %j', (body, claim) => {
    expect(banned(body, claim).join('\n')).toContain(claim);
  });
});

describe('criterion 3: web addresses with letters outside English', () => {
  test.each(['bäckerei.de', 'café-rosé.com'])('criterion 3: an unknown address is named: %s', (url) => {
    expect(check(`Visit ${url} today`, ['https://bakery.test']).join('\n')).toContain(url);
  });
});

// A client's currency may be any two-decimal one (`currencies()` in src/clients/brief.ts).
describe('criterion 3: prices in other currencies the platform accepts', () => {
  test.each(['99 SEK', 'SGD 99', 'HKD 99', 'NOK 99', '99 DKK', 'ZAR 99', 'PLN 99', 'AED 99', '99 kr', '99 zł'])(
    'criterion 3: an unknown price is named: %s',
    (price) => {
      expect(check(`A box is ${price} today`, ['Bread.']).join('\n')).toContain('99');
    },
  );
});

describe('criterion 3: percentages written in words in French, Spanish and German', () => {
  test.each(['99 pour cent', '99 por ciento', '99 Prozent'])('criterion 3: an unknown percentage is named: %s', (percent) => {
    expect(check(`${percent} off`, ['Bread.']).join('\n')).toContain('99');
  });
});

describe('criterion 3: HTML tags', () => {
  test.each(['<img/src=x onerror=alert(1)>', '<svg/onload=alert(1)>'])(
    'criterion 3: a tag with a slash before its attributes is named: %s',
    (tag) => {
      expect(check(`Bread ${tag} today`, ['Bread.']).join('\n')).toContain('HTML tag');
    },
  );
});

describe('criterion 3: both ends of a percentage range written in words', () => {
  test.each(['Save 10 to 50% today', 'Save between 10 and 50% today'])('criterion 3: the unknown lower number is named: %j', (body) => {
    expect(check(body, ['Save up to 50% on bread.']).join('\n')).toContain('10');
  });
});

describe('criterion 3: a price after the target of a Markdown link', () => {
  test.each([
    '[Order](https://bakery.test "Now $99")', // a title, shown on hover
    '[Order](https://bakery.test now only $99)', // not a link, so all of it is shown
  ])('criterion 3: the unknown price is named: %j', (body) => {
    expect(check(body, ['Bread. https://bakery.test']).join('\n')).toContain('99');
  });
});

// Writers and past posts use typographic punctuation. It is not part of the address it touches.
describe('criterion 3: a known address next to typographic punctuation', () => {
  const url = 'https://bakery.test/menu';

  test.each([`Order at “${url}” today`, `Order at ${url}… today`, `Order at ${url}—today`, `See ${url}’s list`, `« Voir ${url}» ici`])(
    'criterion 3: it is accepted in the draft: %j',
    (body) => {
      expect(check(body, [url])).toEqual([]);
    },
  );

  test('criterion 3: it is accepted when the past post puts curly quotes around it', () => {
    expect(check(`Order at ${url} today`, [`Our page: “${url}”`])).toEqual([]);
  });
});

describe('criterion 3: a price whose unknown number is written in a short form', () => {
  test.each([
    ['Only 99,- € today', '99'], // German and Austrian price notation
    ['Win $12k today', '12'], // 12,000, though $12 is known
    ['Win $12 million today', '12'],
  ])('criterion 3: it is named: %j', (body, number) => {
    expect(check(body, ['A box is $12.']).join('\n')).toContain(number);
  });
});

// Swiss notation groups thousands with an apostrophe. CHF is a currency the platform accepts.
describe('criterion 3: a price with an apostrophe between the thousands', () => {
  test.each(["CHF 1'999", 'CHF 1’999'])('criterion 3: the unknown price is named although 1 is known: %s', (price) => {
    expect(check(`A box is ${price} today`, ["Box 1 costs CHF 1'299."]).join('\n')).toContain('999');
  });
});

describe('criterion 3: a price with the currency written as a word', () => {
  test.each(['99 francs', '99 Franken', '99 pesos'])('criterion 3: the unknown price is named: %s', (price) => {
    expect(check(`A box is ${price} today`, ['Bread.']).join('\n')).toContain('99');
  });
});
