# Marketing agents

These run inside the platform. Code decides the order; agents do not talk freely to each other.

```
confirmed brief
   -> researcher
   -> content strategist | email strategist | paid ads strategist   (in parallel)
   -> lead strategist     merges them into one plan and one budget
   -> automatic checks    totals, dates, limits, schema
   -> critic              one round of fixes at most
   -> human
```

## Who does what

| Agent | Input | Output |
|---|---|---|
| Intake | Form, website text, files | Brief draft and missing questions |
| Researcher | Brief, public web pages | Audience, competitors and seasonal facts, each with a source link |
| Content strategist | Brief, research, past results | Themes, post types and rhythm for social and blog |
| Email strategist | Brief, list size and consent mix (counts only, no addresses) | Campaigns, segments and sequences |
| Paid ads strategist | Brief, spending limits, past results | Whether to advertise at all, then offer, audience, tests and budget |
| Lead strategist | Everything above | One campaign plan |
| Critic | Plan and brief | Problems, with the part of the brief each one breaks |
| Content writers | Approved plan, one calendar slot, client assets | One piece of content |
| Analyst | Daily metrics, plan targets | Weekly summary and proposed changes |

## Rules for strategists

1. **Start from the client's goal**, not from a list of channels. Leaving a channel out is a good answer when the budget or audience does not support it.
2. **Label every claim**: `client` (they said it), `source` (with a link) or `assumption`. Never invent numbers, testimonials or results.
3. **Targets are ranges with a reason**, based on the client's past results where they exist. With no history, say so and make the first month a test.
4. **Fit the team's capacity.** A plan that needs 30 approvals a week will not be followed.
5. **Fewer, better.** At most three themes and four channels per campaign.
6. **Say what would prove the plan wrong** and when to check.
7. **No paid ads** unless conversion tracking is confirmed in the brief.
8. **Stay inside** the budget, spending limits, banned claims and industry rules. If the goal cannot be met within them, say so.

## Safety

- The researcher and intake agents read outside text, so they get **no tools that write anything**. Their output is checked against a schema before another agent sees it.
- Outside text is passed as clearly marked data, never mixed into instructions.
- Agents never see email addresses, credentials or another client's data.
- Every call is saved in `agent_runs` with its cost. At the client's monthly AI cap, planning stops and a human is told.
- If output fails its schema, retry once with the error, then fail visibly.

## Testing quality

Keep 10 past Redot clients as test briefs, with private details removed. For each, a team member scores the plan from 1 to 5 on: fits the goal, specific to this client, realistic, would I send this to the client?

Rerun and compare scores whenever a prompt or model changes. Do not ship a change that lowers them.

## Models

The model name is set per agent in config, never in code. Start with a strong model for the lead strategist and critic and a cheaper one for writers and intake. Change them based on test scores and cost.

The owner's starting choices, with prices in US dollars per million tokens (input / output), checked on Anthropic's pricing page on 2026-12-27:

| Agent | Model | Price |
|---|---|---|
| Intake | `claude-haiku-5-5` | 0.10 / 0.50 for prompts up to 100,000 tokens; 0.50 / 2.50 above |
| Lead strategist, critic | `claude-opus-5-6` | 4 / 20 |
| All other agents | `claude-sonnet-5-6` | 2 / 10 |

Each model in config names its `provider`. Changing provider is a config change plus one adapter in `src/agents/providers.ts`.
