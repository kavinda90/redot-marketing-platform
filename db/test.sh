#!/bin/sh
# Rebuilds a throwaway database from the migrations, then runs the safety tests.
set -eu
: "${DATABASE_URL:?Set DATABASE_URL to a throwaway test database}"

name=$(psql "$DATABASE_URL" -XAtc 'select current_database()')
case "$name" in
  *test*) ;;
  *) echo "Refusing: this wipes the database, and '$name' has no 'test' in its name." >&2; exit 1 ;;
esac

export PGOPTIONS='-c client_min_messages=warning'
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c 'drop schema public cascade; create schema public;'
for file in db/migrations/*.sql; do
  psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 --single-transaction -f "$file"
done
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f db/tests/safety.sql >/dev/null
echo 'Database safety tests passed.'
