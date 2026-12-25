#!/bin/sh
# Applies each file in db/migrations to DATABASE_URL once, in name order.
set -eu
: "${DATABASE_URL:?Set DATABASE_URL to the database to migrate}"
cd "$(dirname "$0")/.."

export PGOPTIONS='-c client_min_messages=warning'
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 --single-transaction \
  -c 'create schema if not exists meta' \
  -c 'create table if not exists meta.migrations (name text primary key, applied_at timestamptz not null default now())'

for file in db/migrations/*.sql; do
  name=$(basename "$file")
  applied=$(echo "select 1 from meta.migrations where name = :'name'" | psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -v name="$name")
  [ -z "$applied" ] || continue
  # One transaction: the migration and its record are saved together or not at all.
  echo "insert into meta.migrations (name) values (:'name');" |
    psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -v name="$name" --single-transaction -f "$file" -f -
  echo "Applied $name"
done
