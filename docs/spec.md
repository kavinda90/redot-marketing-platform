# Version 1 spec

## Goal

A Redot staff member submits a client. The platform plans the client's marketing, a human approves, and the platform carries it out and reports back.

Users in version 1 are Redot staff only. Clients do not log in.

## Main flow

| Step | Who | Result |
|---|---|---|
| 1. Submit client | Staff | Form plus website address, files and past posts |
| 2. Complete the brief | Intake agent | Fills what it can, marks each fact with its source, asks for what is missing |
| 3. Confirm the brief | **Human** | Brief is locked. Planning cannot start before this |
| 4. Plan | Strategist agents | Campaign plan with channels, calendar, budget split and expected results |
| 5. Approve the plan | **Human** | Approve, reject, or send back with a note |
| 6. Create content | Content agents | Posts, blog edits, emails and ads for each calendar slot |
| 7. Check | Automatic checks and critic | Brand rules, banned claims, facts, links, lengths |
| 8. Approve content | **Human** | Weekly batch review; edit in place |
| 9. Publish, send, launch | Executor | Scheduled, logged, never twice |
| 10. Learn | Analyst agent | Daily checks, weekly summary, proposed changes that go back to step 5 or 8 |

## Screens

1. **Clients**: list, submit form, brief with missing answers highlighted.
2. **Plan**: the proposed plan, reasons, budget split, approve or send back.
3. **Inbox**: everything waiting for a human, across all clients. Shows the exact content, account, cost, time and reason. The main screen; must work well on a phone.
4. **Calendar**: what goes out, where and when.
5. **Client settings**: connections, spending limits, email frequency, kill switch.
6. **Results**: performance against the plan's targets, and the audit log.

## Channels

| Channel | Version 1 | Connection |
|---|---|---|
| Facebook, Instagram | Publish posts | Meta Graph API |
| Blog | Publish and update posts | WordPress REST API |
| Email | Campaigns and simple sequences to subscribers | Mailchimp |
| Ads | Meta campaigns, created paused | Meta ads API or MCP server; decide in P-016 |

Each connector sits behind one interface: `validate`, `execute`, `lookup` (did it happen?) and `metrics`. Every connector has a fake version for tests.

## Executor

Outside platforms time out, and retrying blindly posts or sends twice.

1. Move the action to `executing`. The database checks approval, plan, limits, kill switch and timing.
2. Call the platform.
3. Clear answer: `succeeded` or `failed`. No clear answer: `unknown`.
4. For `unknown`, call `lookup`. If still unclear, a human decides.

Email rebuilds its recipient list from `sendable_contacts` at send time. If the count is higher than the count approved, it stops and asks again.

## Other products

- **dmarketing.ai** owns SEO: crawling, rankings, keywords and SEO blog drafts. Later it passes drafts in as content items with `source = 'dmarketing'`. Do not build SEO features here.
- **Callora** owns lead generation and cold outreach. Later it passes in won clients. Cold outreach never uses this platform's lists or sending domains.

Neither is needed for version 1.

## Out of scope for version 1

Client logins, billing, Google Ads, LinkedIn, TikTok, video, comment and message replies, SEO tools, cold email, automatic budget increases.

## Quality targets

| Check | Target | If missed |
|---|---|---|
| Drafts staff would publish with light edits (week 3) | At least 50% | Fix briefs and prompts before building publishing |
| Plans approved after no more than one revision (week 5) | At least 70% | Fix the strategists |
| Duplicate posts, sends or ad launches | 0 | Stop and fix |
| Outside writes with no `actions` row | 0 | Stop and fix |

The percentages are starting guesses. Adjust them once there is real data.
