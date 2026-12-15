#!/usr/bin/env bash
# Rebuilds a scratch database from every migration, on a local Postgres 16.
# Usage: scripts/db-local/apply.sh [psql connection args...]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
migrations="$here/../../supabase/migrations"
PSQL=(psql -v ON_ERROR_STOP=1 -q "$@")
# This drops and rebuilds a database and creates roles, so it only ever runs
# against a server on this machine: a Unix socket or a loopback address.
# PGHOST or a -h argument pointing anywhere else stops it here.
server="$("${PSQL[@]}" -d postgres -Atc "select coalesce(host(inet_server_addr()), 'socket')")"
case "$server" in
  socket | 127.* | ::1) ;;
  *) echo "Refusing to reset ss_local on $server: point this at a local Postgres." >&2; exit 1 ;;
esac
"${PSQL[@]}" -d postgres -c "drop database if exists ss_local" -c "create database ss_local"
"${PSQL[@]}" -d ss_local -f "$here/stubs.sql"
for file in "$migrations"/*.sql; do
  # pg_cron and pg_net are replaced by the stubs above.
  sed -E '/create extension if not exists (pg_cron|pg_net)/d' "$file" |
    "${PSQL[@]}" -d ss_local -v file="$(basename "$file")" -f - ||
    { echo "FAILED: $(basename "$file")" >&2; exit 1; }
done
echo "applied $(ls "$migrations"/*.sql | wc -l) migrations"
