-- The job queue gets its own role: pg-boss must own its tables, and the worker must not log in as
-- the database owner. rmp_queue has no rights on business data.
do $$
begin
  if not exists (select from pg_roles where rolname = 'rmp_queue') then
    create role rmp_queue nologin;
  end if;
end $$;

-- An owner that is not a superuser gets only admin rights on a role it creates. It needs to act as
-- rmp_queue to give it the schema and to set its default privileges.
do $$
begin
  execute format('grant rmp_queue to %I with inherit true, set true', current_user);
end $$;

-- The schema holds only heartbeats so far, so it is dropped and made again under its new owner.
drop schema if exists pgboss cascade;
create schema pgboss authorization rmp_queue;

-- No other role gets access. The queue owns this schema and may put anything in it, such as a view
-- that runs a function as its reader, so the health page reads job state on the queue login.
