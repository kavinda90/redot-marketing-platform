-- Proves the rules in docs/policy.md hold in the database itself.
begin;

create function pg_temp.must_fail(cmd text, expected text) returns void language plpgsql as $$
begin
  begin
    execute cmd;
  exception when others then
    if sqlerrm not like '%' || expected || '%' then
      raise exception 'expected "%", got "%" from: %', expected, sqlerrm, cmd;
    end if;
    return;
  end;
  raise exception 'should have been refused: %', cmd;
end $$;

create function pg_temp.approve(k text) returns void language sql as $$
  insert into approvals (action_id, payload_hash, decision, decided_by)
  select id, payload_hash, 'approved', '00000000-0000-0000-0000-000000000001' from actions where idempotency_key = k
$$;

insert into users (id, email, name, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.com', 'Owner', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'viewer@example.com', 'Viewer', 'viewer');
insert into clients (id, name, timezone, currency) values
  ('00000000-0000-0000-0000-00000000000a', 'Client A', 'America/Vancouver', 'CAD'),
  ('00000000-0000-0000-0000-00000000000b', 'Client B', 'Asia/Singapore', 'SGD');
insert into client_briefs (id, client_id, version, data) values
  ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000a', 1, '{}');
insert into campaigns (id, client_id, brief_id, name) values
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000b1', 'Spring');

-- Planning needs a confirmed brief, confirmed by the right person.
select pg_temp.must_fail($$insert into campaign_plans (client_id, campaign_id, version, data) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 1, '{}')$$, 'must be confirmed');
select pg_temp.must_fail($$update client_briefs set confirmed_at = now(), confirmed_by = '00000000-0000-0000-0000-000000000002'$$, 'owner or approver');
update client_briefs set confirmed_at = now(), confirmed_by = '00000000-0000-0000-0000-000000000001';
select pg_temp.must_fail($$update client_briefs set data = '{"x":1}'$$, 'cannot change');

-- Confirming writes one audit row, with ids only.
do $$ begin
  assert (select count(*) = 1 and bool_and(subject = '00000000-0000-0000-0000-0000000000b1'
      and detail = '{"by":"00000000-0000-0000-0000-000000000001"}')
    from audit_log where event = 'brief.confirmed'), 'one row for the confirmed brief';
end $$;

-- No version's content changes, confirmed or not.
insert into client_briefs (id, client_id, version, data) values
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-00000000000b', 1, '{}');
select pg_temp.must_fail(format('update client_briefs set %s where id = %L', change, '00000000-0000-0000-0000-0000000000b2'), 'cannot change')
from unnest(array['id = gen_random_uuid()', 'data = ''{"x":1}''', 'version = 2',
  'client_id = ''00000000-0000-0000-0000-00000000000a'', version = 2']) change;
do $$ begin assert (select count(*) from audit_log where event = 'brief.confirmed') = 1, 'refused changes write no row'; end $$;

-- A brief that arrives already confirmed is audited too.
insert into client_briefs (id, client_id, version, data, confirmed_by, confirmed_at) values
  ('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-00000000000b', 2, '{}', '00000000-0000-0000-0000-000000000001', now());
do $$ begin
  assert (select count(*) from audit_log where event = 'brief.confirmed' and subject = '00000000-0000-0000-0000-0000000000b3') = 1;
  assert not has_function_privilege('rmp_web', 'public.brief_confirmed()', 'execute'), 'public can run brief_confirmed';
  assert not has_function_privilege('rmp_web', 'public.brief_rules()', 'execute'), 'public can run brief_rules';
end $$;

-- A plan cannot arrive already approved.
insert into campaign_plans (id, client_id, campaign_id, version, data, status) values
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 1, '{}', 'approved');
do $$ begin assert (select status from campaign_plans) = 'proposed'; end $$;

insert into content_items (id, client_id, campaign_id, channel) values
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 'facebook');
insert into content_versions (id, client_id, content_item_id, version, body) values
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e1', 1, '{"text":"Hello"}');
select pg_temp.must_fail($$update content_versions set body = '{}'$$, 'cannot be changed');

create function pg_temp.propose(k text, p_type text, p_budget int default null, p_target text default null) returns void language sql as $$
  insert into actions (client_id, campaign_id, content_version_id, type, tier, platform, target_ref, payload, daily_budget_cents, reason, status, idempotency_key)
  values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1',
          p_type, 'auto', 'meta', p_target, '{}', p_budget, 'test', 'approved', k)
$$;
create function pg_temp.start(k text) returns void language sql as $$
  update actions set status = 'executing' where idempotency_key = k
$$;

-- The proposer cannot choose its own tier or status.
select pg_temp.propose('post', 'social.publish');
do $$ begin
  assert (select tier || status from actions where idempotency_key = 'post') = 'approvalproposed';
end $$;
select pg_temp.must_fail($$select pg_temp.start('post')$$, 'no matching human approval');
select pg_temp.must_fail($$update actions set status = 'approved'$$, 'no matching human approval');
select pg_temp.must_fail($$update actions set payload = '{"x":1}'$$, 'cannot change');
select pg_temp.must_fail($$select pg_temp.propose('post', 'social.publish')$$, 'duplicate key');
select pg_temp.must_fail($$select pg_temp.propose('pay', 'billing.change_card')$$, 'unknown action type');

-- Approval needs the right person and the exact payload.
select pg_temp.must_fail($$insert into approvals (action_id, payload_hash, decision, decided_by)
  select id, payload_hash, 'approved', '00000000-0000-0000-0000-000000000002' from actions$$, 'owner or approver');
select pg_temp.must_fail($$insert into approvals (action_id, payload_hash, decision, decided_by)
  select id, 'other', 'approved', '00000000-0000-0000-0000-000000000001' from actions$$, 'differs from what was shown');
select pg_temp.approve('post');

-- Even approved content waits for an approved plan and respects the kill switch.
select pg_temp.must_fail($$select pg_temp.start('post')$$, 'no approved plan');
update campaign_plans set status = 'approved', decided_by = '00000000-0000-0000-0000-000000000001';
update clients set kill_switch = true;
select pg_temp.must_fail($$select pg_temp.start('post')$$, 'kill switch');
select pg_temp.propose('stop', 'ads.pause', null, 'ad-0');
select pg_temp.start('stop');
update clients set kill_switch = false;
select pg_temp.start('post');
select pg_temp.must_fail($$select pg_temp.start('post'); update actions set status = 'proposed' where idempotency_key = 'post'$$, 'cannot go from');

-- A timed-out action cannot simply be retried.
update actions set status = 'unknown' where idempotency_key = 'post';
select pg_temp.must_fail($$select pg_temp.start('post')$$, 'cannot go from unknown');

-- Spending limits.
select pg_temp.propose('ad1', 'ads.launch', 3000, 'ad-1');
select pg_temp.approve('ad1');
select pg_temp.must_fail($$select pg_temp.start('ad1')$$, 'no spending limit');
insert into spend_limits values ('00000000-0000-0000-0000-00000000000a', 'meta', 5000, 100000000, '00000000-0000-0000-0000-000000000001');
select pg_temp.start('ad1');
select pg_temp.propose('ad2', 'ads.launch', 2001, 'ad-2');
select pg_temp.approve('ad2');
select pg_temp.must_fail($$select pg_temp.start('ad2')$$, 'daily spending limit');
update spend_limits set daily_cents = 100000, monthly_cents = 5000;
select pg_temp.must_fail($$select pg_temp.start('ad2')$$, 'monthly spending limit');
select pg_temp.propose('ad1-down', 'ads.budget.set', 1000, 'ad-1');
select pg_temp.approve('ad1-down');
select pg_temp.start('ad1-down');
do $$ begin assert (select daily_cents from ad_budgets where target_ref = 'ad-1') = 1000; end $$;

-- Client B cannot be mixed into client A's campaign.
select pg_temp.must_fail($$insert into content_items (client_id, campaign_id, channel) values
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000c1', 'blog')$$, 'foreign key');

-- Email consent.
insert into contacts (client_id, email)
select '00000000-0000-0000-0000-00000000000a', x || '@example.com'
from unnest(array['none', 'express', 'oldbuyer', 'newbuyer', 'oldinquiry', 'unsub', 'withdrawn', 'busy']) x;
insert into consents (client_id, contact_id, basis, source, obtained_at, expires_at, withdrawn_at)
select c.client_id, c.id, v.basis, 'signup form', now() - v.age, v.exp, v.gone
from (values
  ('express',    'express',          interval '5 years',  null::timestamptz, null::timestamptz),
  ('oldbuyer',   'implied_purchase', interval '25 months', now() + interval '9 years', null),
  ('newbuyer',   'implied_purchase', interval '23 months', null, null),
  ('oldinquiry', 'implied_inquiry',  interval '7 months', null, null),
  ('unsub',      'express',          interval '1 day',    null, null),
  ('withdrawn',  'express',          interval '1 day',    null, now()),
  ('busy',       'express',          interval '1 day',    null, null)
) v(who, basis, age, exp, gone)
join contacts c on c.email = v.who || '@example.com';
insert into suppressions values ('00000000-0000-0000-0000-00000000000a', 'unsub@example.com', 'unsubscribed');
insert into email_deliveries (action_id, contact_id)
select a.id, c.id from contacts c, (select id from actions order by id limit 2) a where c.email = 'busy@example.com';
do $$ begin
  assert (select string_agg(email, ',' order by email) from sendable_contacts) = 'express@example.com,newbuyer@example.com',
    (select string_agg(email, ',' order by email) from sendable_contacts);
end $$;

select pg_temp.must_fail('delete from audit_log', 'cannot be changed');
do $$ begin assert (select count(*) from audit_log) > 5; end $$;

-- Staff changes are audited without personal details, and an account link is cleared before it changes.
update users set auth_issuer = 'https://issuer.test', auth_subject = 'sub-1' where role = 'viewer';
select pg_temp.must_fail($$update users set auth_subject = 'sub-2' where role = 'viewer'$$, 'clear the account link');
insert into sessions (token_hash, user_id, expires_at)
values (sha256('t'), '00000000-0000-0000-0000-000000000002', now() + interval '1 hour');
update users set auth_issuer = null, auth_subject = null where role = 'viewer';
do $$ begin
  assert (select count(*) from sessions) = 0, 'unlinking must end sessions';
  assert (select count(*) from audit_log where subject = '00000000-0000-0000-0000-000000000002') = 3;
  assert not exists (select from audit_log where detail::text ~ '(example\.com|issuer\.test|sub-1|Viewer)');
end $$;

-- The last active owner stays, a named actor must be an active owner, and the audit row names them.
select pg_temp.must_fail($$update users set active = false where role = 'owner'$$, 'at least one active owner');
select pg_temp.must_fail($$update users set role = 'viewer' where role = 'owner'$$, 'at least one active owner');
insert into users (id, email, name, role, active) values
  ('00000000-0000-0000-0000-000000000003', 'gone@example.com', 'Gone', 'owner', false);
select pg_temp.must_fail($$select set_config('rmp.actor', '00000000-0000-0000-0000-000000000003', true);
  update users set role = 'approver' where id = '00000000-0000-0000-0000-000000000002'$$, 'only an active owner');
select set_config('rmp.actor', '00000000-0000-0000-0000-000000000001', true);
update users set role = 'approver' where id = '00000000-0000-0000-0000-000000000002';
select set_config('rmp.actor', '', true);
do $$ begin
  assert (select detail ->> 'by' from audit_log where subject = '00000000-0000-0000-0000-000000000002' order by id desc limit 1)
    = '00000000-0000-0000-0000-000000000001';
end $$;
update users set role = 'viewer' where id = '00000000-0000-0000-0000-000000000002';

-- A new client is submitted by an active owner or approver, and audited with ids only.
select pg_temp.must_fail($$insert into clients (name, timezone, currency, created_by)
  values ('Client C', 'UTC', 'CAD', '00000000-0000-0000-0000-000000000002')$$, 'owner or approver');
insert into clients (id, name, timezone, currency, created_by) values
  ('00000000-0000-0000-0000-00000000000c', 'Client C', 'UTC', 'CAD', '00000000-0000-0000-0000-000000000001');
do $$ begin
  assert (select detail from audit_log where event = 'client.submitted' and client_id = '00000000-0000-0000-0000-00000000000c')
    = '{"by":"00000000-0000-0000-0000-000000000001"}';
end $$;

-- A request for planning is audited once, for an active owner or approver and the client's own campaign.
do $$
declare
  a uuid := '00000000-0000-0000-0000-00000000000a';
  c uuid := '00000000-0000-0000-0000-0000000000c1';
  owner_id uuid := '00000000-0000-0000-0000-000000000001';
  request uuid := '00000000-0000-0000-0000-0000000000e1';
begin
  assert not planning_requested(a, c, '00000000-0000-0000-0000-000000000002', request), 'a viewer asked';
  assert not planning_requested(a, c, '00000000-0000-0000-0000-000000000003', request), 'an inactive owner asked';
  assert planning_requested(a, c, owner_id, request);
  assert planning_requested(a, c, owner_id, request);
  assert (select count(*) = 1 and bool_and(client_id = a and subject = c
      and detail = jsonb_build_object('by', owner_id, 'request', request))
    from audit_log where event = 'campaign.planning_requested'), 'one row for one request';
  assert has_function_privilege('rmp_web', 'public.planning_requested(uuid, uuid, uuid, uuid)', 'execute');
  assert not has_function_privilege('rmp_agent', 'public.planning_requested(uuid, uuid, uuid, uuid)', 'execute');
  assert not has_function_privilege('rmp_executor', 'public.planning_requested(uuid, uuid, uuid, uuid)', 'execute');
  assert not has_function_privilege('rmp_queue', 'public.planning_requested(uuid, uuid, uuid, uuid)', 'execute');
end $$;
select pg_temp.must_fail($$select planning_requested('00000000-0000-0000-0000-00000000000b',
  '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000001', gen_random_uuid())$$, 'no such campaign');

-- Agents can propose and draft, and nothing more.
do $$ begin
  execute format('grant usage on schema %s to rmp_agent, rmp_executor, rmp_queue', pg_my_temp_schema()::regnamespace);
end $$;
set local role rmp_agent;
select pg_temp.propose('from-agent', 'social.publish');
select pg_temp.must_fail($$insert into approvals (action_id, payload_hash, decision, decided_by) select id, payload_hash, 'approved', '00000000-0000-0000-0000-000000000001' from actions$$, 'permission denied');
select pg_temp.must_fail($$update actions set status = 'executing'$$, 'permission denied');
select pg_temp.must_fail($$update campaign_plans set status = 'approved'$$, 'permission denied');
select pg_temp.must_fail($$update client_briefs set confirmed_at = now(), confirmed_by = '00000000-0000-0000-0000-000000000001'$$, 'permission denied');
select pg_temp.must_fail($$update spend_limits set daily_cents = 1$$, 'permission denied');
select pg_temp.must_fail($$update clients set kill_switch = false$$, 'permission denied');
select pg_temp.must_fail($$update action_types set tier = 'auto'$$, 'permission denied');
select pg_temp.must_fail($$select * from connections$$, 'permission denied');
select pg_temp.must_fail($$select * from contacts$$, 'permission denied');
select pg_temp.must_fail($$select * from public.sessions$$, 'permission denied for table sessions');
select pg_temp.must_fail($$delete from public.sessions$$, 'permission denied for table sessions');
reset role;

-- The executor can carry out, not approve.
set local role rmp_executor;
update actions set status = 'succeeded', external_id = 'x' where idempotency_key = 'ad1';
select pg_temp.must_fail($$insert into approvals (action_id, payload_hash, decision, decided_by) select id, payload_hash, 'approved', '00000000-0000-0000-0000-000000000001' from actions$$, 'permission denied');
select pg_temp.must_fail($$update actions set status = 'executing' where idempotency_key = 'from-agent'$$, 'no matching human approval');
select count(*) from sendable_contacts;
select pg_temp.must_fail($$select * from public.sessions$$, 'permission denied for table sessions');
select pg_temp.must_fail($$delete from public.sessions$$, 'permission denied for table sessions');
reset role;

-- The queue owns pgboss and may plant code there, so the web role must have no way to reach it.
do $$ begin
  assert not has_schema_privilege('rmp_web', 'pgboss', 'usage, create'), 'rmp_web can reach pgboss';
  assert not exists (
    select from pg_default_acl d, aclexplode(d.defaclacl) a
    where d.defaclnamespace = 'pgboss'::regnamespace and a.grantee = 'rmp_web'::regrole), 'rmp_web has default privileges in pgboss';
end $$;

-- The job queue has no business data and cannot approve.
set local role rmp_queue;
select pg_temp.must_fail($$select * from public.users$$, 'permission denied');
select pg_temp.must_fail($$select * from public.actions$$, 'permission denied');
select pg_temp.must_fail($$select * from public.contacts$$, 'permission denied');
select pg_temp.must_fail($$select * from public.connections$$, 'permission denied');
select pg_temp.must_fail($$insert into public.approvals (action_id, payload_hash, decision, decided_by) values (gen_random_uuid(), 'x', 'approved', '00000000-0000-0000-0000-000000000001')$$, 'permission denied');
select pg_temp.must_fail($$update public.actions set status = 'approved'$$, 'permission denied');
select pg_temp.must_fail($$select * from public.sessions$$, 'permission denied');
select pg_temp.must_fail($$delete from public.sessions$$, 'permission denied');
reset role;

rollback;
