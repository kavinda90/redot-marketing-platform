# Policy: what needs a human

Changed by a human only. The rules marked **DB** are enforced in `db/migrations/0001_init.sql` and proven by `db/tests/safety.sql`.

## Actions

| Action | Rule |
|---|---|
| Research, plans, drafts, reports | Automatic |
| Create an ad campaign that is paused | Automatic, once the plan is approved |
| Pause an ad campaign or email sequence | Automatic, always allowed |
| Publish or remove a post or blog article | Approval |
| Send an email campaign; turn on or change a sequence | Approval |
| Launch or resume ads; change any budget | Approval |
| Payment methods, contracts, deleting accounts, anything not listed | Not possible |

## Rules

1. Only an active owner or approver can approve. Agents cannot. **DB**
2. An approval covers exactly what was shown. If anything changes, it needs a new approval. **DB**
3. An approval expires after 30 days, or sooner if the action says so. **DB**
4. Nothing goes out without a confirmed brief and an approved plan. **DB**
5. No spending limit set means no ads. **DB**
6. Active daily budgets must fit both the client's daily limit and what is left of the monthly limit. **DB**
7. The kill switch stops everything for a client except pausing. **DB**
8. Agents cannot read credentials or contacts, or change limits, approvals or the kill switch. **DB**
9. Every step is recorded, and the record cannot be edited. **DB**
10. Also set spending caps inside each ad platform. Platforms can go over a daily budget on a given day, and reported spend arrives late, so our limits are not exact.

"DB" holds only if each part of the app connects with its own database role: `rmp_web`, `rmp_agent` or `rmp_executor`. A connection as the database owner bypasses it.

## Email

- Recipients come only from `sendable_contacts`. **DB** view: recorded consent that has not expired or been withdrawn, not unsubscribed or bounced, under the weekly limit.
- Every email has a working unsubscribe link, the sender's name, postal address and contact details.
- Unsubscribes apply at once. Read them from the email service before every send.
- Stop all sends for a client when complaints reach 0.1% or bounces reach 2% of a send. Starting values.
- An imported list needs a consent source and date for each contact. Without them it cannot be emailed.
- Consent expiry follows Canadian rules. **Get advice on the rules for each other country before sending there.**

## Content

- No invented facts, reviews, testimonials, prices or guarantees.
- Health, finance, legal, alcohol and similar clients need their industry rules in the brief before any content is made.
- People in photos need permission on file.
- Follow each platform's rules on labelling AI-made images.

## Loosening a rule

Consider making an action type automatic only after at least 50 proposals with 95% approved unchanged. Change it for one action type at a time, through a migration that a human reads line by line.
