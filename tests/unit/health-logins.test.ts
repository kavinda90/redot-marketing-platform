// Which login /health reads each row with. No database: the planted-code test covers the real one.
import { expect, test, vi } from 'vitest';
import { getHealth } from '../../src/health';

const db = vi.hoisted(() => vi.fn());
vi.mock('../../src/db', () => ({ db }));

test('without a usable queue login, Worker is down and pgboss is not read on the web login', async () => {
  const web = vi.fn().mockResolvedValue([{}]);
  db.mockImplementation(async (part: string) => {
    if (part !== 'web') throw new Error('refused');
    return { $queryRaw: web };
  });
  expect(await getHealth()).toEqual({ app: 'ok', database: 'ok', worker: 'down' });
  expect(web).toHaveBeenCalledTimes(1); // the database check, nothing else
});
