# Start here

Starter repo for the Redot marketing platform. You submit a client; strategist agents plan the campaigns; you approve; the platform publishes, sends and reports.

There is no app code yet. What exists: the dev agents, a board to run them from, their guardrails, the database schema with its safety rules, the spec and a starting backlog.

## Set up (about 30 minutes)

1. Put this folder in a new **private** GitHub repo.
   ```bash
   git init -b main && git add -A && git commit -m "Starter repo"
   gh repo create redot-marketing-platform --private --source=. --push
   ```
2. In GitHub, protect `main`: require a pull request with 0 required approvals, require the `check` job to pass, block force pushes, and allow no bypass. This stops anything reaching `main` without passing checks. GitHub may require a paid plan to protect branches in private repos.
3. Install what the board uses: a current [Claude Code](https://code.claude.com/docs) and the [GitHub CLI](https://cli.github.com). Sign in to both (`claude`, then `gh auth login` and `gh auth setup-git`). Open `claude` once in this folder and accept the trust question.
4. Check it works on your machine (needs Node 22+ and a throwaway Postgres 16 database):
   ```bash
   createdb rmp_test
   DATABASE_URL=postgres://localhost/rmp_test npm run check
   ```
5. Read `docs/spec.md` and `docs/policy.md`. Change anything you disagree with now, while it is cheap.
6. Start the applications in `docs/access-checklist.md`. They depend on other companies, so start them first.

## Daily use

```bash
DATABASE_URL=postgres://localhost/rmp_test npm run board
```

Open http://localhost:4400 and press **Start**. Leave the terminal open and the computer awake; work stops when either closes and continues from the same step next time.

- **Request a feature** adds your idea to the backlog.
- **Needs you** holds the decisions only you can make.
- **In progress** shows each step and what the agent is doing right now.
- **No daily limit** in Settings replaces the daily dollar limit: agents work until your Claude subscription limit, wait, and continue the same step after it resets. The limit per item still applies.
- **Pause** finishes the current step first. **Stop now** ends it; that step runs again later.

### What asks you

| Moment | You are asked when |
|---|---|
| Planner suggests a feature | It is outside version 1, adds a cost, changes a policy, or touches money, consent, credentials or client data |
| Plan is ready | It touches approvals, outside platforms, sign-in, the database, packages or the rules, or the planner has a question |
| Work is ready to merge | Any of the above, or tests were removed, or it changes over 400 lines |
| Something is stuck | Two rounds of fixes failed, or an item hit its spending limit |
| Checkpoint | The plan says to stop and judge the product |

Everything else goes from plan to merge by itself. The rules are in `factory/rules.mjs`. Nothing is ever deployed by the board.

For the first few items, turn off **Merge low-risk work without asking** in Settings and read each pull request, until you trust the results.

### Good to know

- The backlog is in `.factory/`, on this computer only and not in git. `git clean -x` deletes it, so back it up.
- Only one board should run at a time.
- Agents run on this computer with your user account. They get no GitHub login from the board, and the board rejects changes to files they may not touch, but this is not a sealed sandbox. Keep client credentials off this computer, or run the board on a separate machine or user account.

## What is where

| Path | What |
|---|---|
| `CLAUDE.md` | Rules every dev agent follows |
| `.claude/agents/` | The four dev agents |
| `factory/` | The board and the runner behind it |
| `.claude/hooks/guard.mjs` | Keeps each agent in its own files |
| `docs/spec.md` | What version 1 does |
| `docs/strategists.md` | The marketing agents that plan campaigns |
| `docs/policy.md` | What needs your approval |
| `factory/seed.json` | The starting backlog |
| `schemas/` | Exact shape of a client brief and a campaign plan |
| `db/` | Database schema and its safety tests |

## Two sets of agents

- **Dev agents** (`.claude/agents/`) build the software. They never touch client accounts.
- **Marketing agents** (`docs/strategists.md`) run inside the software. They never touch the code.
