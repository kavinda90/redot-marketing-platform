# Staging on Render

A test copy of the platform, online, for Redot staff.

- **Made-up clients only.** No real client names, data, websites with personal details, or contacts.
- **No publishing, email or ads credentials.** Add none.
- Prices, plan names and screen names change. Check them on Render's site; this guide does not promise them.

## What you will create

`render.yaml` in the repo describes four paid items, all in the Oregon region:

| Name | What it is |
|---|---|
| `rmp-staging-db` | PostgreSQL 16 database |
| `rmp-staging-web` | The web service: the screens people use |
| `rmp-staging-worker` | The worker: background jobs |
| `rmp-staging-prepare` | The prepare job: updates the database. You run it by hand before each deploy |

The prepare job is the only one that holds the database owner's address. It is a Render "cron job", which must have a schedule, so it also runs by itself once a year. That is harmless.

## Before you start

1. A Render account with a payment method, connected to the GitHub repo.
2. **A separate Anthropic key for staging, with its own monthly spending cap.** Do not reuse any other key.
3. A Zoho client for staff sign-in (see **Staff sign-in** in `START-HERE.md`). Use a new one for staging, of type **Server-based Applications**.
4. Four different passwords, made by a password manager: 32 characters, **letters and digits only**. Save them there. They are for the web, queue, agent and executor database logins.

Never put any of these in a file, an email, a chat or the repo.

## Variables

| Variable | Prepare job | Web service | Worker | What to enter |
|---|---|---|---|---|
| `DATABASE_URL` | yes | never | never | Nothing: Render fills it in |
| `DB_HOST` | | yes | yes | Nothing: Render fills it in |
| `DB_PORT` | | yes | yes | Nothing: Render fills it in |
| `DB_NAME` | | yes | yes | Nothing: Render fills it in |
| `WEB_DB_PASSWORD` | yes | yes | | Password 1 |
| `QUEUE_DB_PASSWORD` | yes | yes | yes | Password 2, the same in all three |
| `AGENT_DB_PASSWORD` | yes | | yes | Password 3 |
| `EXECUTOR_DB_PASSWORD` | yes | | yes | Password 4 |
| `APP_URL` | | yes | | The web service's `https://` address |
| `AUTH_CLIENT_ID` | | yes | | From the Zoho client |
| `AUTH_CLIENT_SECRET` | | yes | | From the Zoho client |
| `AUTH_EMAIL_DOMAIN` | | yes | | Already set to `redot.global` |
| `MARKETING_ANTHROPIC_API_KEY` | | | yes | The staging Anthropic key |
| `NODE_VERSION` | yes | yes | yes | Already set to `22` |

A password used in two places must be exactly the same in both.

## Create the services

1. In Render, make a new **Blueprint** and pick this repo, branch `main`.
2. **Read Render's preview before you confirm.** It should show the four items above, on paid plans. If it shows an error or anything different, stop and report it. The field and plan names in `render.yaml` have not been tested against Render.
3. Enter the values from the table. For `APP_URL`, you do not know the address yet: enter `https://rmp-staging-web.onrender.com` for now.
4. Confirm.
5. **Turn off the Blueprint's automatic sync** in the Blueprint's settings. Otherwise a merge that edits `render.yaml` could change your services without you.

Creating the Blueprint starts the first deploys at once. The worker may fail until the prepare job has run. That is expected.

## First deploy

1. Open `rmp-staging-prepare`, wait for its build, and **run it now** (trigger a run).
2. Read its log. Success ends with four lines, `The web login is ready.` and the same for `agent`, `executor` and `queue`. If it fails, the log says why. Do not go on until it succeeds.
3. Open `rmp-staging-worker` and deploy it again.
4. Open `rmp-staging-web` and copy its real address. If it differs from what you entered, change `APP_URL` to it.
5. In Zoho, add `<APP_URL>/auth/callback` as an authorised redirect URI, with your real address in place of `<APP_URL>`. It starts with `https://`. Set the homepage URL to `APP_URL`.
6. Deploy the web service again.

If the log says it could not run `psql`, or that the user may not create roles, stop and report it. You can also type `psql --version` in the web service's **Shell**, though the job may not have the same tools. Whether `psql` is there has not been confirmed. The second fallback for both is an ordinary server (Lightsail), which the same two scripts support.

## Add the first owner

Open the **Shell** of `rmp-staging-web` and type, with your own details:

```bash
node scripts/hosted.mjs staff add --email you@redot.global --name "Your Name" --role owner
```

It answers `Done.` The same command manages everyone else: `role`, `deactivate`, `activate` and `unlink`, each with `--email`. Roles are `owner`, `approver` and `viewer`. Deactivate leavers at once.

## Check it works

1. Open `<APP_URL>/health`. **Read the three lines.** App, Database and Worker must each say `ok`. The page loads even when the database is down, so Render showing the service as healthy is not enough. The worker line can take a few minutes.
2. Sign in with your Zoho account.
3. Submit a made-up client.
4. In Render, watch **Memory** for the web service over the first days. 512 MB has not been proven enough: on a developer's Mac it used about 260 MB after a few hundred page loads, which is only a hint. If it nears the limit or the service restarts, move up a plan. The staff command shares this memory while it runs.

## Deploy a new version

Automatic deploys are off. Each time, use the same commit for all three:

1. In `rmp-staging-prepare`, deploy (build) the commit, then run the job.
2. Read its log. Stop if it failed.
3. Deploy the worker.
4. Deploy the web service.
5. Open `/health` and read the three lines.

To change a database password, change it in every service that has it, run the prepare job, then deploy the worker and web service again.

## Roll back

Rolling back returns the **code, not the database**.

1. Note the commit that last worked.
2. Deploy that commit to the worker **and** the web service. Keep the two on the same commit. Do not run the prepare job.
3. Check `/health` and sign in.

If the old code does not work with the newer database, either have the problem fixed and deploy the fix, or delete the database and start again (staging data is made up).

## Delete it all

1. Delete `rmp-staging-web`, `rmp-staging-worker`, `rmp-staging-prepare` and then `rmp-staging-db`. Deleting the database destroys its data.
2. Delete the Blueprint.
3. In Zoho, delete the staging client, or at least its redirect address.
4. In Anthropic, delete the staging key.
5. In Render's billing page, check that nothing is still charging.
