-- Staff sign-in: sessions, the link to a person's account at the sign-in provider, and an audit of
-- every change to staff.

-- One spelling per address. Existing rows are fixed before the constraint is added.
update users set email = lower(btrim(email)) where email <> lower(btrim(email));

alter table users
  add column auth_issuer text,
  add column auth_subject text,
  add constraint users_email_normal check (email = lower(btrim(email))),
  add constraint users_link_whole check ((auth_issuer is null) = (auth_subject is null)),
  add constraint users_link_unique unique (auth_issuer, auth_subject);

-- Only a hash of the session token is kept.
create table sessions (
  token_hash bytea primary key check (octet_length(token_hash) = 32),
  user_id    uuid not null references users,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on sessions (user_id);
grant select, insert, delete on sessions to rmp_web;

-- A link is cleared before another account can take its place.
create function user_link_rules() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.auth_subject is not null and new.auth_subject is not null
     and (new.auth_issuer, new.auth_subject) is distinct from (old.auth_issuer, old.auth_subject) then
    raise exception 'clear the account link before setting another';
  end if;
  return new;
end $$;
create trigger user_link_rules before update on users
  for each row execute function user_link_rules();

-- Audit rows can never be deleted, so they name fields and never hold a name, email, issuer or sub.
create function user_changed() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  was    jsonb := '{}';
  fields text[];
begin
  if tg_op = 'UPDATE' then was := to_jsonb(old); end if;
  select array_agg(f) into fields
  from unnest(array['name', 'email', 'role', 'active', 'auth_issuer', 'auth_subject']) f
  where coalesce(was -> f, 'null') <> (to_jsonb(new) -> f);
  if fields is null then return null; end if;

  insert into audit_log (event, subject, detail)
  values (case tg_op when 'INSERT' then 'user.added' else 'user.changed' end, new.id,
    jsonb_build_object(
      'fields', fields,
      'old_role', was -> 'role', 'new_role', new.role,
      'old_active', was -> 'active', 'new_active', new.active,
      'login', session_user)
    || case when fields && array['auth_issuer', 'auth_subject']
         then jsonb_build_object('link', case when new.auth_subject is null then 'cleared' else 'set' end)
         else '{}' end);

  -- Deactivating or unlinking signs the person out everywhere.
  if not new.active or (was ->> 'auth_subject' is not null and new.auth_subject is null) then
    delete from sessions where user_id = new.id;
  end if;
  return null;
end $$;
create trigger user_changed after insert or update on users
  for each row execute function user_changed();

revoke execute on function user_link_rules(), user_changed() from public;
