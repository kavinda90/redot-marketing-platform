-- At most one approved plan per campaign: the same rule as before, as an expression index.
-- `prisma db pull` (7.10.1) reads a partial unique index on campaign_id as a one-to-one relation,
-- which is wrong and fails validation. It leaves expression indexes out of the schema.
-- Other statuses give null, and nulls never conflict.
-- Give later partial unique indexes this form, and check that `db pull` changes nothing.
drop index one_approved_plan;
create unique index one_approved_plan on campaign_plans ((case when status = 'approved' then campaign_id end));
