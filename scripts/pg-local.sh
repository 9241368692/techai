#!/usr/bin/env bash
# Starts a throwaway local PostgreSQL 16 cluster for dev/tests (staging-only). Usage: pg-local.sh start|stop
set -euo pipefail
BIN=/usr/lib/postgresql/16/bin
DATA=${PUBOS_PGDATA:-/tmp/pubos-pg}
PORT=${PUBOS_PGPORT:-54329}
case "${1:-start}" in
  start)
    if [ ! -d "$DATA" ]; then
      install -d -o postgres -g postgres "$DATA"
      su postgres -c "$BIN/initdb -D $DATA -A trust -E UTF8 >/dev/null"
    fi
    su postgres -c "$BIN/pg_ctl -D $DATA -o '-p $PORT -k /tmp -c listen_addresses=127.0.0.1' -l $DATA/log -w start" >/dev/null || true
    su postgres -c "psql -h 127.0.0.1 -p $PORT -d postgres -tc \"select 1 from pg_roles where rolname='pubos'\"" | grep -q 1 || \
      su postgres -c "psql -h 127.0.0.1 -p $PORT -d postgres -c \"create role pubos superuser login\"" >/dev/null
    echo "postgres://pubos@127.0.0.1:$PORT/postgres" ;;
  stop) su postgres -c "$BIN/pg_ctl -D $DATA -m fast stop" ;;
esac
