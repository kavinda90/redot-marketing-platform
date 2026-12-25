// Board state: one JSON file and one log per item, in .factory/ (not in git).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULTS = { autoMerge: true, autoIdeas: true, untilLimit: false, itemBudget: 15, dailyBudget: 40 };

export class Store {
  constructor(dir, seed) {
    this.dir = dir;
    this.file = join(dir, 'state.json');
    mkdirSync(join(dir, 'logs'), { recursive: true });
    if (existsSync(this.file)) {
      this.data = JSON.parse(readFileSync(this.file, 'utf8'));
      this.data.settings = { ...DEFAULTS, ...this.data.settings };
    } else {
      this.data = { nextNumber: 21, settings: { ...DEFAULTS }, spend: {}, lastIdeas: null, items: [] };
      for (const item of seed) this.add({ ...item, source: 'plan' });
      this.save();
    }
  }

  save() {
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 1));
    renameSync(`${this.file}.tmp`, this.file);
  }

  get items() { return this.data.items; }
  get settings() { return this.data.settings; }
  find(id) { return this.items.find((item) => item.id === id); }
  isDone(id) { const item = this.find(id); return !item || item.status === 'done' || item.status === 'dropped'; }

  add({ id, title, details = '', source, kind = 'feature', after = [], top = false }) {
    const item = {
      id: id ?? `P-${String(this.data.nextNumber++).padStart(3, '0')}`,
      title, details, source, kind, after,
      status: 'backlog', stage: null, decision: null, notes: [], feedback: null,
      rounds: 0, cost: 0, created: new Date().toISOString(),
    };
    // Your requests go ahead of the planner's own ideas.
    let at = this.items.length;
    if (top) at = 0;
    else if (source === 'you') {
      const first = this.items.findIndex((other) => other.source === 'planner' && other.status === 'backlog');
      if (first >= 0) at = first;
    }
    this.items.splice(at, 0, item);
    return item;
  }

  log(id, who, text) {
    const line = JSON.stringify({ at: new Date().toISOString(), who, text: String(text).slice(0, 4000) });
    appendFileSync(join(this.dir, 'logs', `${id}.jsonl`), `${line}\n`);
  }

  readLog(id, last = 300) {
    const file = join(this.dir, 'logs', `${id}.jsonl`);
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-last).map((line) => JSON.parse(line));
  }

  today() { return new Date().toLocaleDateString('en-CA'); }
  spentToday() { return this.data.spend[this.today()] ?? 0; }
  addCost(item, dollars) {
    if (item) item.cost += dollars;
    this.data.spend[this.today()] = this.spentToday() + dollars;
  }
}
