// Starts one part of the app on a server: `web`, `worker` or `staff <arguments>`. Builds the database
// URLs that part needs from DB_HOST, DB_PORT, DB_NAME and its passwords. `npm start` stays local only.
// Never prints a value.
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { fileURLToPath } from 'node:url';

const COMMANDS = {
  web: { parts: ['web', 'queue'], args: ['node_modules/next/dist/bin/next', 'start', '-H', '0.0.0.0'] },
  worker: { parts: ['queue', 'agent', 'executor'], args: ['--import', 'tsx', 'src/worker/index.ts'] },
  staff: { parts: ['web'], args: ['--import', 'tsx', 'scripts/staff.ts'] },
};

function fail(message) {
  console.error(message);
  process.exit(1);
}

function needed(name) {
  return process.env[name] || fail(`${name} is not set.`);
}

function databaseUrl(part) {
  const host = needed('DB_HOST');
  const port = needed('DB_PORT');
  const name = needed('DB_NAME');
  const password = needed(`${part.toUpperCase()}_DB_PASSWORD`);
  const address = host.includes(':') ? `[${host}]` : host;
  const url =
    /^[^\s/?#@]+$/.test(host) &&
    /^\d+$/.test(port) &&
    URL.parse(`postgres://${address}:${port}/${encodeURIComponent(name)}`);
  if (!url) fail('DB_HOST or DB_PORT is not valid.');
  url.username = `${name}_${part}`;
  url.password = encodeURIComponent(password);
  return url.href;
}

const [name, ...rest] = process.argv.slice(2);
if (!Object.hasOwn(COMMANDS, name ?? '')) fail('Usage: node scripts/hosted.mjs web | worker | staff <arguments>');
// The owner's URL belongs to the database preparation step alone.
if (process.env.DATABASE_URL) fail('DATABASE_URL must not be set for the app. Remove it from this service.');

const { parts, args } = COMMANDS[name];
const env = { ...process.env };
for (const part of parts) {
  const variable = `${part.toUpperCase()}_DATABASE_URL`;
  env[variable] ||= databaseUrl(part);
}

const child = spawn(process.execPath, [...args, ...(name === 'staff' ? rest : [])], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env,
  stdio: 'inherit',
});
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    child.kill(signal);
    // A child that will not stop is ended before the host gives up on us.
    setTimeout(() => child.kill('SIGKILL'), 9_000).unref();
  });
}
child.on('error', () => fail(`Could not start the ${name} process.`));
child.on('exit', (code, signal) => process.exit(code ?? 128 + constants.signals[signal]));
