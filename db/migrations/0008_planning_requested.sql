-- Audits one request for planning. A person's repeat of the same request adds no second row.
-- False when they may not ask.
create function planning_requested(p_client uuid, p_campaign uuid, p_by uuid, p_request uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not coalesce(is_approver(p_by), false) then
    return false;
  end if;
  -- The lock makes two calls for one campaign take turns.
  perform 1 from campaigns where id = p_campaign and client_id = p_client for no key update;
  if not found then
    raise exception 'this client has no such campaign';
  end if;
  if not exists (select from audit_log
      where event = 'campaign.planning_requested' and subject = p_campaign and detail ->> 'request' = p_request::text) then
    insert into audit_log (client_id, event, subject, detail)
    values (p_client, 'campaign.planning_requested', p_campaign, jsonb_build_object('by', p_by, 'request', p_request));
  end if;
  return true;
end $$;

revoke execute on function planning_requested(uuid, uuid, uuid, uuid) from public;
grant execute on function planning_requested(uuid, uuid, uuid, uuid) to rmp_web;
