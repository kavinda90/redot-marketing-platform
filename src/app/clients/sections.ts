// The one list of the brief's sections and their questions. Not a client file, so that server pages can call it.
export type Kind = 'text' | 'url' | 'long' | 'list' | 'number' | 'money' | 'date' | 'yesno' | 'channels' | 'outcome';
export type Field = [path: string, label: string, kind?: Kind];
export type Section = [title: string, fields: Field[]];

const numbers = (count: number) => Array.from({ length: count }, (_, index) => index);

const audience = (index: number): Field[] => {
  const prefix = index ? `Audience ${index + 1}: ` : '';
  return [
    [`audience.${index}.who`, index ? `${prefix}who they are` : 'Who they are', 'long'],
    [`audience.${index}.problem`, index ? `${prefix}their problem` : 'Their problem', 'long'],
  ];
};

const offer = (index: number): Field[] => [
  [`offers.${index}.name`, `Offer ${index + 1}: name`],
  [`offers.${index}.details`, `Offer ${index + 1}: details`, 'long'],
  [`offers.${index}.valid_until`, `Offer ${index + 1}: valid until`, 'date'],
];

// Paths are those of the brief schema.
export const sections = (audiences = 1, offers = 3): Section[] => [
  ['Business', [
    ['business.what_they_sell', 'What they sell', 'long'],
    ['business.industry', 'Industry'],
    ['business.markets', 'Countries and cities served', 'list'],
    ['business.why_customers_choose_them', 'Why customers choose them', 'list'],
  ]],
  ['Goal', [
    ['goal.outcome', 'Outcome wanted', 'outcome'],
    ['goal.metric', 'The one number that decides success'],
    ['goal.current_value', 'Current value', 'number'],
    ['goal.target_value', 'Target value', 'number'],
    ['goal.deadline', 'Deadline', 'date'],
    ['goal.value_per_result_cents', 'Value of one lead, sale or booking', 'money'],
  ]],
  ['Audience', numbers(audiences).flatMap(audience)],
  ['Offers', numbers(offers).flatMap(offer)],
  ['Budget', [['budget.monthly_ads_cents', 'Monthly ad budget', 'money']]],
  ['Brand', [
    ['brand.voice', 'Voice', 'long'],
    ['brand.avoid', 'Things to avoid', 'list'],
    ['brand.languages', 'Languages', 'list'],
  ]],
  ['Channels', [
    ['channels.available', 'Channels available', 'channels'],
    ['channels.past_results', 'Past results', 'long'],
    ['channels.email_list_size', 'Email list size', 'number'],
  ]],
  ['Measurement and rules', [
    ['measurement.conversion_tracking_checked', 'Conversion tracking tested', 'yesno'],
    ['rules.banned_claims', 'Banned claims', 'list'],
    ['rules.regulated_industry', 'Regulated industry', 'yesno'],
    ['rules.industry_rules', 'Industry rules', 'list'],
  ]],
  ['Capacity', [['capacity.approvals_per_week', 'Approvals the client can give per week', 'number']]],
];

/** The title of the section an answer belongs to, by the first part of its path. */
export function sectionOf(path: string) {
  const key = path.split('.')[0];
  return sections().find(([, fields]) => fields.some(([field]) => field.split('.')[0] === key))?.[0];
}
