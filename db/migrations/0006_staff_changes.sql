-- Staff changes: who made each one, and there is always an active owner.
-- The web login names the signed-in owner in rmp.actor, local to the transaction. Once used, the
-- setting reads as an empty string on that connection, so empty and null both mean "no actor".

create function staff_rules() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  actor    text := nullif(current_setting('rmp.actor', true), '');
  removing boolean := false;
begin
  if tg_op = 'UPDATE' then
    removing := old.role = 'owner' and old.active and not (new.role = 'owner' and new.active);
  end if;
  if actor is null and not removing then return new; end if;

  -- One at a time: the checks below then see what the change before this one committed.
  perform pg_advisory_xact_lock(hashtext('rmp.staff'));
  if actor is not null and not exists (select from users where id::text = actor and role = 'owner' and active) then
    raise exception 'only an active owner can change staff';
  end if;
  if removing then
    -- Above read committed the check reads an old snapshot. Locking the other owners makes it fail
    -- if one has changed since. Not done otherwise: two owners removing each other would deadlock.
    if current_setting('transaction_isolation') in ('repeatable read', 'serializable') then
      perform from users where role = 'owner' and active and id <> old.id for update;
    end if;
    if not exists (select from users where role = 'owner' and active and id <> old.id) then
      raise exception 'there must be at least one active owner';
    end if;
  end if;
  return new;
end $$;
create trigger staff_rules before insert or update on users
  for each row execute function staff_rules();

-- As in 0003, plus `by`.
create or replace function user_changed() returns trigger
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
      'login', session_user,
      'by', nullif(current_setting('rmp.actor', true), ''))
    || case when fields && array['auth_issuer', 'auth_subject']
         then jsonb_build_object('link', case when new.auth_subject is null then 'cleared' else 'set' end)
         else '{}' end);

  -- Deactivating or unlinking signs the person out everywhere.
  if not new.active or (was ->> 'auth_subject' is not null and new.auth_subject is null) then
    delete from sessions where user_id = new.id;
  end if;
  return null;
end $$;

revoke execute on function staff_rules(), user_changed() from public;
