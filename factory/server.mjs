// npm run board: serves the board on this computer only.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Runner } from './runner.mjs';
import { Store } from './store.mjs';

const here = dirname(fileURLToPath(import.meta.url));

export function createBoard({ root = dirname(here), dir = join(root, '.factory'), pollMs } = {}) {
  const store = new Store(dir, JSON.parse(readFileSync(join(here, 'seed.json'), 'utf8')));
  const runner = new Runner({ root, store, pollMs });

  const state = () => ({
    running: runner.running, looping: Boolean(runner.looping), stopping: Boolean(runner.stopping),
    busy: runner.busy, waitingUntil: runner.waitingUntil, error: runner.error, wantIdeas: runner.wantIdeas,
    spentToday: store.spentToday(), settings: store.settings,
    items: store.items.map(({ spec, notes, feedback, ...item }) => item),
  });

  const actions = {
    async start() { await runner.start(); },
    async pause() { runner.pause(); },
    async stop() { runner.stop(); },
    async ideas() { runner.wantIdeas = true; if (!runner.running) await runner.start(); },
    async request({ title, details, top }) {
      if (typeof title !== 'string' || !title.trim()) throw new Error('Give the request a title.');
      const after = store.isDone('P-001') ? [] : ['P-001']; // everything needs the app skeleton
      const item = store.add({ title: title.trim().slice(0, 160), details: String(details ?? '').slice(0, 20000), source: 'you', after, top: Boolean(top) });
      store.log(item.id, 'you', 'Submitted');
      store.save();
      return { id: item.id };
    },
    async decide({ id, decision, answer, note }) { await runner.decide(id, decision, answer, String(note ?? '')); },
    async top({ id }) {
      const item = waiting(id);
      store.items.splice(store.items.indexOf(item), 1);
      store.items.unshift(item);
      store.save();
    },
    async drop({ id }) {
      waiting(id).status = 'dropped';
      store.log(id, 'you', 'Dropped');
      store.save();
    },
    async settings(input) {
      for (const key of ['autoMerge', 'autoIdeas', 'untilLimit']) if (typeof input[key] === 'boolean') store.settings[key] = input[key];
      for (const key of ['itemBudget', 'dailyBudget']) if (Number.isFinite(input[key]) && input[key] > 0) store.settings[key] = input[key];
      store.save();
    },
  };
  function waiting(id) {
    const item = store.find(id);
    if (item?.status !== 'backlog' || item.kind === 'checkpoint') throw new Error('Only waiting items can be changed.');
    return item;
  }

  const server = createServer(async (request, response) => {
    const send = (status, body, type = 'application/json') => {
      response.writeHead(status, {
        'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'",
      });
      response.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      // Other websites open in your browser must not be able to use the board.
      const { port } = server.address();
      if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(request.headers.host)) return send(403, { error: 'Open the board on localhost.' });
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'GET') {
        if (url.pathname === '/') return send(200, readFileSync(join(here, 'board.html'), 'utf8'), 'text/html; charset=utf-8');
        if (url.pathname === '/api/state') return send(200, state());
        if (url.pathname === '/api/item') {
          const id = url.searchParams.get('id');
          const item = store.find(id);
          if (!item && id !== 'ideas') return send(404, { error: 'Not found' });
          return send(200, { item: item ?? null, log: store.readLog(id) });
        }
        return send(404, { error: 'Not found' });
      }
      const name = url.pathname.replace('/api/', '');
      if (request.method !== 'POST' || !Object.hasOwn(actions, name)) return send(404, { error: 'Not found' });
      if (request.headers['x-board'] !== '1') return send(403, { error: 'Not allowed' });
      let raw = '';
      for await (const chunk of request) { raw += chunk; if (raw.length > 100000) return send(413, { error: 'Too long' }); }
      const result = await actions[name](JSON.parse(raw || '{}'));
      return send(200, result ?? {});
    } catch (error) {
      return send(400, { error: error.message });
    }
  });
  return { server, store, runner };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server, runner } = createBoard();
  const port = Number(process.env.BOARD_PORT ?? 4400);
  server.on('error', (error) => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use. The board may already be running, or set BOARD_PORT.` : error.message);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => console.log(`Board: http://localhost:${port}\nKeep this window open. Ctrl+C stops the board and any running agent.`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { runner.stop(); setTimeout(() => process.exit(0), 500); });
}
