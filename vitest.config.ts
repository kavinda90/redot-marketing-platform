import { randomUUID } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { configDefaults, defineConfig, type Plugin } from 'vitest/config';

// These change things the other files share, so they run one at a time, before any other file starts.
const alone = [
  'P-002-owner', // creates the database roles shared by the whole server, and grants admin rights on them
  'P-002-recovery', // alters those roles, and uses a database named rmp
  'P-024-local-only', // copies all of node_modules, which other runs write temporary files into
  'P-033-dev-log', // runs the dev server inside this checkout
].map((name) => `tests/acceptance/${name}.test.ts`);

// One ID for the whole run, so that the test files build the app only once between them.
const env = { VITEST_RMP_RUN_ID: randomUUID() };

// In watch mode one process does many runs, so each rerun gets a new ID and builds again.
const newRunOnRerun: Plugin = {
  name: 'rmp-new-run-on-rerun',
  configureVitest({ vitest }) {
    vitest.onTestsRerun(() => {
      const runId = randomUUID();
      for (const project of vitest.projects) project.config.env.VITEST_RMP_RUN_ID = runId;
    });
  },
};

export default defineConfig({
  test: {
    projects: [
      {
        extends: false,
        plugins: [newRunOnRerun],
        test: { name: 'alone', env, include: alone, maxWorkers: 1, sequence: { groupOrder: 1 } },
      },
      {
        extends: false,
        plugins: [newRunOnRerun],
        test: {
          name: 'together',
          env,
          include: ['tests/acceptance/**/*.test.ts', 'tests/unit/**/*.test.ts'],
          exclude: [...configDefaults.exclude, ...alone],
          maxWorkers: Math.min(4, Math.max(2, Math.floor(availableParallelism() / 2))),
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
