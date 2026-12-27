-- Who submitted each client, and an audit row for every new one. Null for rows made before this.
alter table clients add column created_by uuid references users;

-- After the insert, so that a repeated submission that inserts nothing records nothing.
-- The audit row holds ids only, never a name, website or answer.
create function client_submitted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.created_by is not null and not is_approver(new.created_by) then
    raise exception 'only an active owner or approver can submit a client';
  end if;
  insert into audit_log (client_id, event, subject, detail)
  values (new.id, 'client.submitted', new.id, jsonb_build_object('by', new.created_by));
  return null;
end $$;
create trigger client_submitted after insert on clients
  for each row execute function client_submitted();

revoke execute on function client_submitted() from public;
