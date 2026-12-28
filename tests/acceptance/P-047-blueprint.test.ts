// P-047 criteria 13 and 14: render.yaml and docs/staging.md, read as files. Nothing contacts Render,
// so these cannot show that Render accepts the file.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ROOT } from './P-001-helpers';

// Already installed through ESLint. It has no types, hence require.
const yaml = createRequire(import.meta.url)('js-yaml') as { load: (text: string) => unknown };

interface EnvVar {
  key?: string;
  value?: unknown;
  sync?: boolean;
  generateValue?: boolean;
  fromGroup?: string;
  fromDatabase?: { name: string; property: string };
}
interface Service {
  type: string;
  name: string;
  plan?: string;
  region?: string;
  autoDeploy?: unknown;
  autoDeployTrigger?: unknown;
  buildCommand?: string;
  startCommand?: string;
  preDeployCommand?: string;
  healthCheckPath?: string;
  schedule?: string;
  envVars?: EnvVar[];
  previews?: { generation?: unknown };
  pullRequestPreviewsEnabled?: unknown;
}
interface Blueprint {
  services: Service[];
  databases: { name: string; databaseName?: string; plan?: string; region?: string; postgresMajorVersion?: unknown; ipAllowList?: unknown[] }[];
  envVarGroups?: unknown[];
  previews?: { generation?: unknown };
  previewsEnabled?: unknown;
}

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const blueprint = () => yaml.load(read('render.yaml')) as Blueprint;
const service = (type: string) => blueprint().services.find((s) => s.type === type)!;
const keys = (s: Service) => (s.envVars ?? []).map((v) => v.key!).sort();
const off = (value: unknown) => value === false || value === 'off';

test('criterion 13: one web service, one worker, one cron job and one PostgreSQL 16 database', () => {
  const { services, databases, envVarGroups } = blueprint();
  expect(services.map((s) => s.type).sort()).toEqual(['cron', 'web', 'worker']);
  expect(databases).toHaveLength(1);
  expect(String(databases[0]!.postgresMajorVersion)).toBe('16');
  expect(envVarGroups ?? []).toEqual([]);
});

test('criterion 13: no free plans, no automatic deploys or previews, and no outside database access', () => {
  const file = blueprint();
  for (const item of [...file.services, ...file.databases]) {
    expect(item.plan, `${item.name} needs an explicit plan`).toBeTruthy();
    expect(item.plan).not.toMatch(/free/i);
  }
  for (const s of file.services) {
    expect(off(s.autoDeploy) || off(s.autoDeployTrigger), `${s.name}: automatic deploys`).toBe(true);
    expect([undefined, false, 'off']).toContain(s.pullRequestPreviewsEnabled);
    expect([undefined, false, 'off']).toContain(s.previews?.generation);
  }
  expect(off(file.previews?.generation) || off(file.previewsEnabled), 'previews are turned off').toBe(true);
  expect(file.databases[0]!.ipAllowList).toEqual([]);
});

test('criterion 13: every secret is entered by hand and has no value in the file', () => {
  const all = blueprint().services.flatMap((s) => s.envVars ?? []);
  const secrets = all.filter((v) => /PASSWORD|SECRET|API_KEY|TOKEN/.test(v.key ?? ''));
  expect(secrets.length).toBeGreaterThanOrEqual(6);
  for (const v of secrets) {
    expect(v.sync, v.key).toBe(false);
    expect(Object.keys(v).sort(), v.key).toEqual(['key', 'sync']);
  }
  expect(read('render.yaml')).not.toMatch(/postgres(ql)?:\/\/|sk-ant-/i);
});

test('criterion 13: only the cron job refers to the owner connection string', () => {
  for (const s of blueprint().services) {
    for (const v of s.envVars ?? []) {
      expect(v.fromGroup).toBeUndefined();
      const property = v.fromDatabase?.property;
      if (s.type === 'cron') continue;
      expect(v.key, s.name).not.toBe('DATABASE_URL');
      if (property) expect(['host', 'port', 'database'], `${s.name} ${v.key}`).toContain(property);
    }
  }
  const url = service('cron').envVars!.find((v) => v.key === 'DATABASE_URL');
  expect(url?.fromDatabase).toEqual({ name: blueprint().databases[0]!.name, property: 'connectionString' });
});

test('criterion 13: each item has only the variables the spec gives it', () => {
  const place = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'QUEUE_DB_PASSWORD', 'NODE_VERSION'];
  expect(keys(service('cron'))).toEqual(
    ['DATABASE_URL', 'WEB_DB_PASSWORD', 'QUEUE_DB_PASSWORD', 'AGENT_DB_PASSWORD', 'EXECUTOR_DB_PASSWORD', 'NODE_VERSION'].sort(),
  );
  expect(keys(service('web'))).toEqual(
    [...place, 'WEB_DB_PASSWORD', 'APP_URL', 'AUTH_CLIENT_ID', 'AUTH_CLIENT_SECRET', 'AUTH_EMAIL_DOMAIN'].sort(),
  );
  expect(keys(service('worker'))).toEqual(
    [...place, 'AGENT_DB_PASSWORD', 'EXECUTOR_DB_PASSWORD', 'MARKETING_ANTHROPIC_API_KEY'].sort(),
  );
});

test('criterion 13: the commands run the new scripts, and the job installs no packages', () => {
  const web = service('web');
  expect(web.startCommand).toBe('node scripts/hosted.mjs web');
  expect(web.healthCheckPath).toBe('/health');
  expect(web.buildCommand).toMatch(/npm ci --include=dev.*npm run build/);
  expect(service('worker').startCommand).toBe('node scripts/hosted.mjs worker');
  const cron = service('cron');
  expect(cron.startCommand).toBe('node scripts/prepare-database.mjs');
  expect(cron.schedule).toBeTruthy();
  expect(cron.buildCommand ?? '').not.toMatch(/\b(npm|npx|yarn|pnpm)\b/);
  for (const s of blueprint().services) expect(s.preDeployCommand).toBeUndefined();
});

/**
 * True when one line names the variable together with the service: in words, or as a table row whose
 * column for that service does not say no.
 */
function documented(doc: string, variable: string, word: RegExp) {
  const lines = doc.split('\n');
  const cells = (line: string) => line.split('|').slice(1, -1).map((cell) => cell.trim());
  let header: string[] = [];
  return lines.some((line, i) => {
    if (/^\s*\|?[\s:|-]+-[\s:|-]*$/.test(lines[i + 1] ?? '')) header = cells(line);
    if (!new RegExp(`(?<![A-Z_])${variable}(?![A-Z_])`).test(line)) return false;
    const column = header.findIndex((title) => word.test(title));
    if (line.trim().startsWith('|') && column > 0) return /^(\**)(yes|✓|✔|x\b)/i.test(cells(line)[column] ?? '');
    return word.test(line.replaceAll(variable, ''));
  });
}

const WORDS: Record<string, RegExp> = { web: /\bweb\b/i, worker: /\bworker\b/i, cron: /prepare|\bcron\b|\bjob\b/i };

test('criterion 14: docs/staging.md names every variable in render.yaml and the services that need it', () => {
  const doc = read('docs/staging.md');
  const missing = blueprint().services.flatMap((s) =>
    keys(s).filter((key) => !documented(doc, key, WORDS[s.type]!)).map((key) => `${key} for ${s.name} (${s.type})`),
  );
  expect(missing, 'each needs a line or table row naming the variable and the service').toEqual([]);
});
