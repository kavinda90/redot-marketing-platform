import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { sectionOf, sections } from '../../src/app/clients/sections';

const schema = JSON.parse(readFileSync(new URL('../../schemas/client-brief.schema.json', import.meta.url), 'utf8')) as {
  properties: Record<string, unknown>;
};

test('every top-level property of the brief schema except sources has a section', () => {
  const without = Object.keys(schema.properties).filter((key) => key !== 'sources' && !sectionOf(key));
  expect(without).toEqual([]);
});

test('every question belongs to the section that lists it', () => {
  for (const [title, fields] of sections(3, 5)) {
    for (const [path] of fields) expect(sectionOf(path), path).toBe(title);
  }
});

test('answers get the section of the first part of their path, asked for or not', () => {
  expect(sectionOf('measurement.notes')).toBe('Measurement and rules');
  expect(sectionOf('rules.banned_claims')).toBe('Measurement and rules');
  expect(sectionOf('business.competitors')).toBe('Business');
  expect(sectionOf('audience.1.objections')).toBe('Audience');
});

test('bad input gives no section', () => {
  for (const path of ['sources', 'unknown', '']) expect(sectionOf(path)).toBeUndefined();
});
