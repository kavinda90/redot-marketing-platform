-- The job queue gets its own role: pg-boss must own its tables, and the worker must not log in as
-- the database owner. rmp_queue has no rights on business data.
do $$
begin
  if not exists (select from pg_roles where rolname = 'rmp_queue') then
    create role rmp_queue nologin;
  end if;
end $$;

-- The schema holds only heartbeats so far, so it is dropped and made again under its new owner.
drop schema if exists pgboss cascade;
create schema pgboss authorization rmp_queue;

-- The health page reads job state.
grant usage on schema pgboss to rmp_web;
alter default privileges for role rmp_queue in schema pgboss grant select on tables to rmp_web;
