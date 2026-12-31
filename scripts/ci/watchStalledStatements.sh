#!/usr/bin/env bash
# watchStalledStatements.sh <container>: until the container is gone, every 2 seconds, prints each statement that has run for
# over 5 seconds, with what the kernel says its process is waiting for and how much the disk still has to write. The server's own
# log names only waits on its locks; statements were cancelled after 15 seconds of something else (#3956). Read-only.
set -u
box=$1
while docker inspect "$box" >/dev/null 2>&1; do
  slow=$(docker exec "$box" psql -U onden -d onden -AtF ' ' -c "
    SELECT pid, round(extract(epoch FROM clock_timestamp() - query_start)) || 's', coalesce(wait_event_type || '/' || wait_event, 'on-cpu'),
           left(regexp_replace(query, '\s+', ' ', 'g'), 100)
      FROM pg_stat_activity
     WHERE state = 'active' AND backend_type = 'client backend' AND clock_timestamp() - query_start > interval '5 seconds'" 2>/dev/null)
  if [ -n "$slow" ]; then
    echo "== $(date -u +%H:%M:%S) $(grep -E '^(Dirty|Writeback|MemAvailable):' /proc/meminfo | tr -s ' \n' ' ') io: $(head -1 /proc/pressure/io 2>/dev/null)"
    while read -r pid rest; do
      echo "$pid $rest"
      docker exec --privileged -u root "$box" sh -c "grep -E '^State' /proc/$pid/status; head -6 /proc/$pid/stack" 2>/dev/null | sed 's/^/    /'
    done <<<"$slow"
  fi
  sleep 2
done
