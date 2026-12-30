-- Confirming a brief: every version's content is fixed, and each confirmation is audited.

-- As in 0001, plus: what a version says, and whose it is, never changes, or the version
-- confirmed could differ from the one shown.
create or replace function brief_rules() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if old.confirmed_at is not null then
      raise exception 'a confirmed brief cannot change; add a new version';
    end if;
    if (new.id, new.client_id, new.version, new.data) is distinct from (old.id, old.client_id, old.version, old.data) then
      raise exception 'a brief version cannot change; add a new version';
    end if;
  end if;
  if new.confirmed_by is not null and not is_approver(new.confirmed_by) then
    raise exception 'only an active owner or approver can confirm a brief';
  end if;
  return new;
end $$;

-- Runs once per brief: a confirmed row cannot be updated again. No brief content (policy rule 9).
create function brief_confirmed() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into audit_log (client_id, event, subject, detail)
  values (new.client_id, 'brief.confirmed', new.id, jsonb_build_object('by', new.confirmed_by));
  return null;
end $$;
create trigger brief_confirmed after insert or update on client_briefs
  for each row when (new.confirmed_at is not null) execute function brief_confirmed();

revoke execute on function brief_rules(), brief_confirmed() from public;
