#!/usr/bin/env bash
# watchStalledStatements.sh <container>: until the container is gone, every 2 seconds, prints each statement that has run for
# over 5 seconds with everything else running in its database (vacuum included), and what the kernel says each process is waiting
# for. The server's own log names only waits on its own locks; the search index has a lock the server does not know, and a
# statement behind it looks busy (#3956). Read-only.
set -u
box=$1
while docker inspect "$box" >/dev/null 2>&1; do
  slow=$(docker exec "$box" psql -U onden -d onden -AtF ' ' -c "
    SELECT a.pid, a.datname, a.backend_type, round(extract(epoch FROM clock_timestamp() - a.query_start)) || 's',
           coalesce(a.wait_event_type || '/' || a.wait_event, 'no wait the server knows'), left(regexp_replace(a.query, '\s+', ' ', 'g'), 100)
      FROM pg_stat_activity a
     WHERE a.state = 'active' AND a.pid <> pg_backend_pid() AND a.datname IN (
       SELECT datname FROM pg_stat_activity
        WHERE state = 'active' AND backend_type = 'client backend' AND clock_timestamp() - query_start > interval '5 seconds')
     ORDER BY a.query_start" 2>/dev/null)
  if [ -n "$slow" ]; then
    echo "== $(date -u +%H:%M:%S)"
    while read -r pid rest; do
      echo "$pid $rest"
      docker exec --privileged -u root "$box" sh -c "grep -E '^State' /proc/$pid/status; head -3 /proc/$pid/stack" 2>/dev/null | sed 's/^/    /'
    done <<<"$slow"
  fi
  sleep 2
done
