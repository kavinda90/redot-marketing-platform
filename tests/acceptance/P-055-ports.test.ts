// P-055 criterion 9: test processes running at the same time are never given the same port.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ROOT, freePort } from './P-001-helpers';
import { PRELUDE, project } from './P-055-helpers';

/** Asks for many ports while other files do the same, and stays alive until they all have. */
const asks = (file: number) => `${PRELUDE}
import { freePort } from './P-001-helpers';
test('asks for ports', async () => {
  log({ file: ${file}, at: 'start' });
  const end = Date.now() + 20000;
  while (entries().filter((e) => e.at === 'start').length < 2 && Date.now() < end) await sleep(50);
  const ports = [];
  for (let i = 0; i < 200; i += 1) ports.push(await freePort());
  log({ file: ${file}, at: 'ports', pool: process.env.VITEST_POOL_ID, ports });
  await sleep(1000);
}, 60000);
`;

test('criterion 9: processes side by side get no port in common', async () => {
  const files: Record<string, string> = {
    'tests/acceptance/P-001-helpers.ts': readFileSync(join(ROOT, 'tests/acceptance/P-001-helpers.ts'), 'utf8'),
  };
  for (let i = 0; i < 4; i += 1) files[`tests/acceptance/C-00${i}.test.ts`] = asks(i);
  const made = project(files);
  try {
    const result = await made.vitest();
    expect(result.code, result.output).toBe(0);
    const got = made.log<{ at: string; pool: string; ports: number[] }>().filter((e) => e.at === 'ports');
    expect(got).toHaveLength(4);
    const owner = new Map<number, string>();
    for (const { pool, ports } of got) {
      for (const port of ports) {
        expect(owner.get(port) ?? pool, `port ${port} was given to two workers`).toBe(pool);
        owner.set(port, pool);
      }
    }
    expect(new Set(owner.values()).size, 'the files did not run side by side').toBeGreaterThan(1);
  } finally {
    made.remove();
  }
}, 150_000);

test('criterion 9: ports are below the range the system hands out, free, and not repeated while held', async () => {
  const held: Server[] = [];
  const ports: number[] = [];
  try {
    for (let i = 0; i < 50; i += 1) {
      const port = await freePort();
      const server = createServer();
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
      held.push(server);
      ports.push(port);
    }
  } finally {
    for (const server of held) server.close();
  }
  expect(new Set(ports).size).toBe(50);
  // Linux starts handing out at 32768, macOS at 49152.
  expect(Math.max(...ports)).toBeLessThan(32768);
  expect(Math.min(...ports)).toBeGreaterThan(1024);
});

test('criterion 9: two ports asked for before either is used are different', async () => {
  const ports = await Promise.all(Array.from({ length: 20 }, () => freePort()));
  expect(new Set(ports).size).toBe(20);
});
