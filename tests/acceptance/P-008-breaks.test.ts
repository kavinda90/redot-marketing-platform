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
