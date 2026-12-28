# Start here

Starter repo for the Redot marketing platform. You submit a client; strategist agents plan the campaigns; you approve; the platform publishes, sends and reports.

The app is a skeleton with staff sign-in and a health page. Also here: the dev agents, a board to run them from, their guardrails, the database schema with its safety rules, the spec and a starting backlog.

## Set up (about 30 minutes)

1. Put this folder in a new **private** GitHub repo.
   ```bash
   git init -b main && git add -A && git commit -m "Starter repo"
   gh repo create redot-marketing-platform --private --source=. --push
   ```
2. In GitHub, protect `main`: require a pull request with 0 required approvals, require the `check` job to pass, block force pushes, and allow no bypass. This stops anything reaching `main` without passing checks. GitHub may require a paid plan to protect branches in private repos.
3. Install what the board uses: a current [Claude Code](https://code.claude.com/docs) and the [GitHub CLI](https://cli.github.com). Sign in to both (`claude`, then `gh auth login` and `gh auth setup-git`). Open `claude` once in this folder and accept the trust question.
4. Set up the app (needs Node 22.12+, the `psql` client and a local Postgres 16 that is running):
   ```bash
   npm run setup
   ```
   This installs packages, creates the `rmp_dev` and `rmp_test` databases, migrates `rmp_dev`, creates one database login per part of the app and writes the env file. Then run `npm run dev` and `npm run worker` in two terminals and open http://localhost:3000/health. The app answers only on this computer. To sign in, follow **Staff sign-in** below.

   The env file holds five variables. `WEB_DATABASE_URL`, `AGENT_DATABASE_URL`, `EXECUTOR_DATABASE_URL` and `QUEUE_DATABASE_URL` are the logins the app and worker use. `DATABASE_URL` is the database owner's, for migrations and Prisma tools only. It holds passwords: keep it private.

   **Upgrading** an older checkout: stop the app and worker, then run `npm run setup` again. It keeps your env file and adds the missing variables.

   Check everything works. `check` wipes the database it is given, so use the test one:
   ```bash
   DATABASE_URL=postgres://localhost/rmp_test npm run check
   ```
5. Read `docs/spec.md` and `docs/policy.md`. Change anything you disagree with now, while it is cheap.
6. Start the applications in `docs/access-checklist.md`. They depend on other companies, so start them first.

## Staff sign-in

Staff sign in with their Zoho work account. Only an active person you have added gets in.

1. In [Zoho's API console](https://api-console.zoho.com) (US data centre), add a client of type **Server-based Applications**. Set the homepage URL to the app's address and the authorised redirect URI to `<APP_URL>/auth/callback`, for example `http://localhost:3000/auth/callback`.
2. Add these to the env file yourself (setup does not write them):

   | Variable | Value |
   |---|---|
   | `APP_URL` | The address people open, such as `http://localhost:3000` |
   | `AUTH_CLIENT_ID` | From the Zoho client |
   | `AUTH_CLIENT_SECRET` | From the Zoho client. Keep it private |
   | `AUTH_EMAIL_DOMAIN` | `redot.global` |
   | `AUTH_ISSUER` | Optional. Defaults to `https://accounts.zoho.com` |

3. Add the first owner, then restart the app:
   ```bash
   npm run staff -- add --email you@redot.global --name "Your Name" --role owner
   ```

Day to day, an owner manages everyone else on the **Staff** page (`/staff`): add, change role, deactivate and reactivate. The audit log records which owner made each change. Roles are `owner`, `approver` and `viewer`.

The command is for the first owner, unlinking and recovery: `add`, `role`, `deactivate`, `activate` and `unlink`, each with `--email`. There is always at least one active owner: neither the page nor the command can remove the last one.

- **Deactivate leavers at once.** Closing their Zoho mailbox is not enough: a session here lasts until they are deactivated or 12 hours have passed.
- The first sign-in ties the person to that Zoho account. Use `unlink` only when you know why their account changed, such as a mailbox that was made again. The next account to sign in with that address is then accepted.
- **Before launch, complete a real Zoho sign-in yourself.** Then check the app's log. `sign-in: the ID token had no nonce` means Zoho does not return one; sign-in still works, protected by state and PKCE. If you are turned away, the line starting `sign-in refused:` or `sign-in failed` gives the reason.

## Staging

To put a test copy online for staff, with made-up clients only, follow [docs/staging.md](docs/staging.md).

## AI provider

The intake agent suggests brief answers from a client's website. The worker needs a key to call Anthropic.

1. Create a separate Anthropic API account for this app and set a monthly spending cap on it.
2. Add the key to the env file as `MARKETING_ANTHROPIC_API_KEY`, then restart the worker. Do not use the name `ANTHROPIC_API_KEY`: Claude Code reads that one and would bill the dev agents to this account.

**Page text and brief answers are sent to whichever provider is configured** in `src/agents/config.json`, today Anthropic. Email addresses are replaced with `[email]` first.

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
| `.claude/agents/` | The five dev agents |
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
