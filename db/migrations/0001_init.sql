-- Core schema. The safety rules in docs/policy.md are enforced here, so a bug or
-- a manipulated agent cannot get around them from application code.

-- ---------------------------------------------------------------- roles
-- rmp_web: the signed-in UI. rmp_agent: marketing agents. rmp_executor: outside writes.
do $$
declare r text;
begin
  foreach r in array array['rmp_web', 'rmp_agent', 'rmp_executor'] loop
    if not exists (select from pg_roles where rolname = r) then
      execute format('create role %I nologin', r);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- people and clients
create table users (
  id         uuid primary key default gen_random_uuid(),
  email      text not null unique,
  name       text not null,
  role       text not null check (role in ('owner', 'approver', 'viewer')),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table clients (
  id                    uuid primary key default gen_random_uuid(),
  name                  text not null,
  timezone              text not null,
  currency              char(3) not null,
  status                text not null default 'onboarding' check (status in ('onboarding', 'active', 'ended')),
  kill_switch           boolean not null default false,
  max_emails_per_week   int not null default 2 check (max_emails_per_week >= 0),
  monthly_llm_cap_cents int not null default 5000 check (monthly_llm_cap_cents >= 0),
  created_at            timestamptz not null default now()
);

-- Facts, photos, past posts and customer questions that make content specific.
create table client_assets (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid not null references clients,
  kind       text not null,
  title      text not null,
  body       text,
  file_ref   text,
  created_at timestamptz not null default now()
);

create table connections (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references clients,
  platform            text not null,
  external_account_id text not null,
  secret_ref          text not null, -- a pointer to the secret store, never the secret
  status              text not null default 'active' check (status in ('active', 'broken', 'revoked')),
  unique (platform, external_account_id),
  unique (client_id, platform, external_account_id)
);

-- ---------------------------------------------------------------- brief, campaign, plan
create table client_briefs (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null references clients,
  version      int not null,
  data         jsonb not null, -- schemas/client-brief.schema.json
  confirmed_by uuid references users,
  confirmed_at timestamptz,
  created_at   timestamptz not null default now(),
  check ((confirmed_by is null) = (confirmed_at is null)),
  unique (client_id, version),
  unique (id, client_id)
);

create table campaigns (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid not null references clients,
  brief_id   uuid not null,
  name       text not null,
  status     text not null default 'planning' check (status in ('planning', 'active', 'paused', 'done')),
  created_at timestamptz not null default now(),
  foreign key (brief_id, client_id) references client_briefs (id, client_id),
  unique (id, client_id)
);

create table campaign_plans (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null,
  campaign_id uuid not null,
  version     int not null,
  data        jsonb not null, -- schemas/campaign-plan.schema.json
  status      text not null default 'proposed' check (status in ('proposed', 'approved', 'rejected', 'replaced')),
  decided_by  uuid references users,
  decided_at  timestamptz,
  note        text,
  created_at  timestamptz not null default now(),
  foreign key (campaign_id, client_id) references campaigns (id, client_id),
  unique (campaign_id, version)
);
create unique index one_approved_plan on campaign_plans (campaign_id) where status = 'approved';

-- ---------------------------------------------------------------- content
create table content_items (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null,
  campaign_id  uuid not null,
  channel      text not null check (channel in ('facebook', 'instagram', 'blog', 'email', 'meta_ads')),
  planned_for  timestamptz,
  source       text not null default 'platform' check (source in ('platform', 'dmarketing')),
  foreign key (campaign_id, client_id) references campaigns (id, client_id),
  unique (id, client_id)
);

create table content_versions (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null,
  content_item_id uuid not null,
  version         int not null,
  body            jsonb not null,
  check_results   jsonb,
  created_at      timestamptz not null default now(),
  foreign key (content_item_id, client_id) references content_items (id, client_id),
  unique (content_item_id, version),
  unique (id, client_id)
);

-- ---------------------------------------------------------------- actions
-- Anything not listed here cannot be proposed at all.
create table action_types (
  type          text primary key,
  tier          text not null check (tier in ('auto', 'approval')),
  sets_budget   boolean not null default false,
  stops_only    boolean not null default false, -- allowed even when the kill switch is on
  description   text not null
);
insert into action_types values
  ('social.publish',          'approval', false, false, 'Publish a post to Facebook or Instagram'),
  ('social.unpublish',        'approval', false, false, 'Remove a published post'),
  ('blog.publish',            'approval', false, false, 'Publish or update a blog post'),
  ('email.send',              'approval', false, false, 'Send one email campaign'),
  ('email.sequence.activate', 'approval', false, false, 'Turn on or change an automated sequence'),
  ('email.sequence.pause',    'auto',     false, true,  'Pause an automated sequence'),
  ('ads.create_paused',       'auto',     false, false, 'Create an ad campaign that is not running'),
  ('ads.launch',              'approval', true,  false, 'Start or resume an ad campaign'),
  ('ads.budget.set',          'approval', true,  false, 'Change a daily ad budget'),
  ('ads.pause',               'auto',     false, true,  'Pause an ad campaign');

create table actions (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null references clients,
  campaign_id        uuid,
  content_version_id uuid,
  type               text not null references action_types,
  tier               text not null,
  platform           text not null,
  target_ref         text,
  payload            jsonb not null,
  daily_budget_cents int check (daily_budget_cents >= 0),
  reason             text not null,
  scheduled_at       timestamptz not null default now(),
  expires_at         timestamptz not null default now() + interval '30 days',
  payload_hash       text not null,
  idempotency_key    text not null unique,
  status             text not null default 'proposed'
                     check (status in ('proposed', 'approved', 'rejected', 'executing', 'succeeded', 'failed', 'unknown')),
  attempts           int not null default 0,
  external_id        text,
  error              text,
  created_at         timestamptz not null default now(),
  foreign key (campaign_id, client_id) references campaigns (id, client_id),
  foreign key (content_version_id, client_id) references content_versions (id, client_id)
);
create index on actions (status, scheduled_at);
create index on actions (client_id, created_at);

create table approvals (
  id           uuid primary key default gen_random_uuid(),
  action_id    uuid not null unique references actions,
  payload_hash text not null, -- the hash shown to the approver
  decision     text not null check (decision in ('approved', 'rejected')),
  decided_by   uuid not null references users,
  note         text,
  decided_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------- spending
create table spend_limits (
  client_id     uuid not null references clients,
  platform      text not null,
  daily_cents   int not null check (daily_cents >= 0),
  monthly_cents int not null check (monthly_cents >= 0),
  set_by        uuid not null references users,
  primary key (client_id, platform)
);

-- Daily budget reserved for each running ad campaign.
create table ad_budgets (
  client_id   uuid not null references clients,
  platform    text not null,
  target_ref  text not null,
  daily_cents int not null check (daily_cents >= 0),
  primary key (client_id, platform, target_ref)
);

create table metrics_daily (
  client_id   uuid not null references clients,
  platform    text not null,
  target_ref  text not null,
  day         date not null,
  spend_cents int not null default 0,
  data        jsonb not null default '{}',
  primary key (client_id, platform, target_ref, day)
);

-- ---------------------------------------------------------------- email
create table contacts (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid not null references clients,
  email      text not null check (email = lower(btrim(email))),
  data       jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (client_id, email),
  unique (id, client_id)
);

create table consents (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid not null,
  contact_id   uuid not null,
  basis        text not null check (basis in ('express', 'implied_purchase', 'implied_inquiry')),
  source       text not null check (btrim(source) <> ''),
  obtained_at  timestamptz not null check (obtained_at <= now()),
  expires_at   timestamptz,
  withdrawn_at timestamptz,
  foreign key (contact_id, client_id) references contacts (id, client_id),
  check (basis = 'express' or expires_at is not null)
);
create index on consents (contact_id);

create table suppressions (
  client_id  uuid not null references clients,
  email      text not null check (email = lower(btrim(email))),
  reason     text not null check (reason in ('unsubscribed', 'bounced', 'complained', 'manual')),
  created_at timestamptz not null default now(),
  primary key (client_id, email)
);

create table email_deliveries (
  action_id  uuid not null references actions,
  contact_id uuid not null references contacts,
  sent_at    timestamptz not null default now(),
  primary key (action_id, contact_id)
);
create index on email_deliveries (contact_id, sent_at);

-- The only list email may be sent to.
create view sendable_contacts as
select c.id, c.client_id, c.email, c.data
from contacts c
join clients cl on cl.id = c.client_id
where not cl.kill_switch
  and exists (
    select from consents k
    where k.contact_id = c.id and k.withdrawn_at is null
      and (k.expires_at is null or k.expires_at > now()))
  and not exists (
    select from suppressions s where s.client_id = c.client_id and s.email = c.email)
  and (
    select count(*) from email_deliveries d
    where d.contact_id = c.id and d.sent_at > now() - interval '7 days') < cl.max_emails_per_week;

-- ---------------------------------------------------------------- records
create table agent_runs (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references clients,
  campaign_id uuid,
  agent       text not null,
  model       text not null,
  prompt_ref  text not null,
  input       jsonb not null,
  output      jsonb,
  cost_cents  numeric(10, 4) not null default 0,
  status      text not null default 'running' check (status in ('running', 'done', 'failed')),
  created_at  timestamptz not null default now()
);

create table audit_log (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  client_id uuid,
  event     text not null,
  subject   uuid,
  detail    jsonb not null default '{}'
);

-- ================================================================ rules
create function forbid_change() returns trigger language plpgsql as $$
begin
  raise exception '% rows cannot be changed or deleted', tg_table_name;
end $$;

create trigger audit_log_fixed before update or delete on audit_log
  for each row execute function forbid_change();
create trigger content_versions_fixed before update or delete on content_versions
  for each row execute function forbid_change();
create trigger approvals_fixed before update or delete on approvals
  for each row execute function forbid_change();

create function is_approver(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select from users where id = p_user and active and role in ('owner', 'approver'))
$$;

-- A confirmed brief is fixed. Changes need a new version.
create function brief_rules() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and old.confirmed_at is not null then
    raise exception 'a confirmed brief cannot change; add a new version';
  end if;
  if new.confirmed_by is not null and not is_approver(new.confirmed_by) then
    raise exception 'only an active owner or approver can confirm a brief';
  end if;
  return new;
end $$;
create trigger brief_rules before insert or update on client_briefs
  for each row execute function brief_rules();

create function plan_rules() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    if not exists (
      select from campaigns c join client_briefs b on b.id = c.brief_id
      where c.id = new.campaign_id and b.confirmed_at is not null) then
      raise exception 'the client brief must be confirmed before planning';
    end if;
    new.status := 'proposed';
    new.decided_by := null;
    new.decided_at := null;
    return new;
  end if;
  if (new.data, new.campaign_id, new.client_id, new.version)
     is distinct from (old.data, old.campaign_id, old.client_id, old.version) then
    raise exception 'a plan cannot change; add a new version';
  end if;
  if new.status <> old.status then
    if not ((old.status = 'proposed' and new.status in ('approved', 'rejected', 'replaced'))
         or (old.status = 'approved' and new.status = 'replaced')) then
      raise exception 'plan cannot go from % to %', old.status, new.status;
    end if;
    if new.decided_by is null or not is_approver(new.decided_by) then
      raise exception 'only an active owner or approver can decide on a plan';
    end if;
    new.decided_at := now();
    insert into audit_log (client_id, event, subject, detail)
    values (new.client_id, 'plan.' || new.status, new.id, jsonb_build_object('by', new.decided_by));
  end if;
  return new;
end $$;
create trigger plan_rules before insert or update on campaign_plans
  for each row execute function plan_rules();

-- The proposer never chooses the tier, status or hash.
create function action_insert() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare t action_types;
begin
  select * into t from action_types where type = new.type;
  if not found then raise exception 'unknown action type %', new.type; end if;
  if t.sets_budget and (new.daily_budget_cents is null or new.target_ref is null) then
    raise exception '% needs a target and a daily budget', new.type;
  end if;
  if not t.sets_budget and new.daily_budget_cents is not null then
    raise exception '% cannot carry a budget', new.type;
  end if;
  if new.type in ('social.publish', 'blog.publish', 'email.send', 'email.sequence.activate')
     and new.content_version_id is null then
    raise exception '% needs the exact content version', new.type;
  end if;
  new.tier := t.tier;
  new.status := 'proposed';
  new.attempts := 0;
  new.external_id := null;
  new.error := null;
  new.payload_hash := encode(sha256(convert_to(jsonb_build_array(
    new.client_id, new.campaign_id, new.content_version_id, new.type, new.platform,
    new.target_ref, new.payload, new.daily_budget_cents,
    extract(epoch from new.scheduled_at), extract(epoch from new.expires_at))::text, 'UTF8')), 'hex');
  return new;
end $$;
create trigger action_insert before insert on actions
  for each row execute function action_insert();

create function check_budget(a actions) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  lim       spend_limits;
  others    bigint;
  current   int;
  spent     bigint;
  today     date;
  days_left int;
begin
  select daily_cents into current from ad_budgets
  where client_id = a.client_id and platform = a.platform and target_ref = a.target_ref;

  -- Lowering a budget is always allowed.
  if current is null or a.daily_budget_cents > current then
    select * into lim from spend_limits where client_id = a.client_id and platform = a.platform;
    if not found then
      raise exception 'no spending limit is set for this client on %', a.platform;
    end if;
    select coalesce(sum(daily_cents), 0) into others from ad_budgets
    where client_id = a.client_id and platform = a.platform and target_ref <> a.target_ref;
    if others + a.daily_budget_cents > lim.daily_cents then
      raise exception 'over the daily spending limit';
    end if;

    select (now() at time zone timezone)::date into today from clients where id = a.client_id;
    days_left := (date_trunc('month', today) + interval '1 month')::date - today;
    select coalesce(sum(spend_cents), 0) into spent from metrics_daily
    where client_id = a.client_id and platform = a.platform
      and day >= date_trunc('month', today)::date and day < today;
    if spent + (others + a.daily_budget_cents) * days_left > lim.monthly_cents then
      raise exception 'over the monthly spending limit';
    end if;
  end if;

  insert into ad_budgets values (a.client_id, a.platform, a.target_ref, a.daily_budget_cents)
  on conflict (client_id, platform, target_ref) do update set daily_cents = excluded.daily_cents;
end $$;

create function action_update() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t      action_types;
  killed boolean;
begin
  if (new.id, new.client_id, new.campaign_id, new.content_version_id, new.type, new.tier, new.platform,
      new.target_ref, new.payload, new.daily_budget_cents, new.reason, new.scheduled_at, new.expires_at,
      new.payload_hash, new.idempotency_key, new.created_at)
     is distinct from
     (old.id, old.client_id, old.campaign_id, old.content_version_id, old.type, old.tier, old.platform,
      old.target_ref, old.payload, old.daily_budget_cents, old.reason, old.scheduled_at, old.expires_at,
      old.payload_hash, old.idempotency_key, old.created_at) then
    raise exception 'an action cannot change after it is proposed; propose a new one';
  end if;
  if new.status = old.status then
    new.attempts := old.attempts;
    return new;
  end if;

  if not ((old.status = 'proposed'  and new.status in ('approved', 'rejected', 'executing'))
       or (old.status = 'approved'  and new.status in ('rejected', 'executing'))
       or (old.status = 'executing' and new.status in ('succeeded', 'failed', 'unknown'))
       or (old.status = 'unknown'   and new.status in ('succeeded', 'failed'))
       or (old.status = 'failed'    and new.status = 'executing')) then
    raise exception 'action cannot go from % to %', old.status, new.status;
  end if;

  if new.status = 'approved' or (new.status = 'executing' and new.tier = 'approval') then
    if not exists (select from approvals p
                   where p.action_id = new.id and p.decision = 'approved' and p.payload_hash = new.payload_hash) then
      raise exception 'this action has no matching human approval';
    end if;
  end if;

  new.attempts := old.attempts;
  if new.status = 'executing' then
    select * into t from action_types where type = new.type;
    -- Locks the client so two budget changes cannot both pass the limit check.
    select kill_switch into killed from clients where id = new.client_id for update;
    if killed and not t.stops_only then raise exception 'the kill switch is on for this client'; end if;
    if now() < new.scheduled_at then raise exception 'too early: scheduled for %', new.scheduled_at; end if;
    if now() > new.expires_at and not t.stops_only then raise exception 'this action has expired'; end if;
    if not t.stops_only and not exists (
      select from campaign_plans where campaign_id = new.campaign_id and status = 'approved') then
      raise exception 'the campaign has no approved plan';
    end if;
    if t.sets_budget then perform check_budget(new); end if;
    new.attempts := old.attempts + 1;
  end if;

  if new.type = 'ads.pause' and new.status = 'succeeded' then
    delete from ad_budgets
    where client_id = new.client_id and platform = new.platform and target_ref = new.target_ref;
  end if;

  insert into audit_log (client_id, event, subject, detail)
  values (new.client_id, 'action.' || new.status, new.id,
          jsonb_build_object('type', new.type, 'hash', new.payload_hash, 'external_id', new.external_id, 'error', new.error));
  return new;
end $$;
create trigger action_update before update on actions
  for each row execute function action_update();

create function approval_check() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare a actions;
begin
  select * into a from actions where id = new.action_id for update;
  if a.status <> 'proposed' then raise exception 'this action is already %', a.status; end if;
  if not is_approver(new.decided_by) then
    raise exception 'only an active owner or approver can decide';
  end if;
  if new.payload_hash <> a.payload_hash then
    raise exception 'the action differs from what was shown for approval';
  end if;
  new.decided_at := now();
  return new;
end $$;
create trigger approval_check before insert on approvals
  for each row execute function approval_check();

create function approval_apply() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update actions set status = new.decision where id = new.action_id;
  return null;
end $$;
create trigger approval_apply after insert on approvals
  for each row execute function approval_apply();

-- Implied consent under Canada's law runs out: 2 years after a purchase, 6 months after an inquiry.
create function consent_expiry() returns trigger language plpgsql as $$
declare latest timestamptz;
begin
  latest := case new.basis
    when 'implied_purchase' then new.obtained_at + interval '2 years'
    when 'implied_inquiry'  then new.obtained_at + interval '6 months'
  end;
  new.expires_at := least(new.expires_at, latest);
  return new;
end $$;
create trigger consent_expiry before insert or update on consents
  for each row execute function consent_expiry();

-- ================================================================ permissions
revoke execute on all functions in schema public from public;
grant execute on function is_approver(uuid) to rmp_web;
grant usage on schema public to rmp_web, rmp_agent, rmp_executor;

-- Marketing agents: read marketing data, write drafts, propose actions.
grant select on clients, client_assets, client_briefs, campaigns, campaign_plans, content_items,
  content_versions, action_types, actions, spend_limits, ad_budgets, metrics_daily, agent_runs to rmp_agent;
grant insert on campaign_plans, content_items, content_versions, actions, agent_runs to rmp_agent;
grant update (output, cost_cents, status) on agent_runs to rmp_agent;

-- Executor: carry out actions and record results.
grant select on clients, connections, campaigns, campaign_plans, content_items, content_versions,
  action_types, actions, contacts, sendable_contacts, ad_budgets to rmp_executor;
grant update (status, external_id, error) on actions to rmp_executor;
grant insert on email_deliveries to rmp_executor;
grant select, insert on suppressions to rmp_executor;
grant select, insert, update on metrics_daily to rmp_executor;

-- UI: everything a signed-in human can do. The app checks which human.
grant select on all tables in schema public to rmp_web;
grant insert, update on users, clients, client_assets, connections, client_briefs, campaigns, spend_limits to rmp_web;
grant update (status, decided_by, note) on campaign_plans to rmp_web;
grant insert on content_items, content_versions, actions, approvals, contacts, consents, suppressions to rmp_web;
grant update (status, external_id, error) on actions to rmp_web;
grant update (data) on contacts to rmp_web;
grant update (withdrawn_at) on consents to rmp_web;
