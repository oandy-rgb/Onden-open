#!/usr/bin/env bash
# ── Onden restore: the uploads ───────────────────────────────────────────
# Unpacks an onden-content-<ts>.tar.gz (scripts/backup.sh, or the compose
# `backup` service) into the backend's content volume. The one place that knows
# how: scripts/upgrade.sh (rollback) and the help of scripts/restore.sh point
# here. Files that are not in the archive stay.
#
# It uses `compose run`, so the backend may be stopped. The same variables as
# scripts/restore.sh say which stack: ONDEN_COMPOSE_PROJECT, ONDEN_ENV_FILE,
# ONDEN_COMPOSE_FILE, ONDEN_DOCKER_SUDO=1.
#
#   scripts/restore-content.sh backups/onden-content-<ts>.tar.gz
set -euo pipefail

if [[ $# != 1 || "$1" == -* ]]; then
  echo "Usage: scripts/restore-content.sh <onden-content-<ts>.tar.gz>" >&2
  [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]] && exit 0
  exit 2
fi
[[ -f "$1" ]] || { echo "ERROR: backup not found: $1" >&2; exit 1; }

REPO_ROOT="$(dirname "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)")"
compose_args=(-f "${ONDEN_COMPOSE_FILE:-$REPO_ROOT/compose.yaml}")
[[ -z "${ONDEN_COMPOSE_PROJECT:-}" ]] || compose_args=(-p "$ONDEN_COMPOSE_PROJECT" "${compose_args[@]}")
[[ -z "${ONDEN_ENV_FILE:-}" ]] || compose_args=(--env-file "$ONDEN_ENV_FILE" "${compose_args[@]}")
docker_cmd=(docker); [[ "${ONDEN_DOCKER_SUDO:-0}" != 1 ]] || docker_cmd=(sudo docker)

# the archive is gzipped once: tar's -z undoes it, so nothing decompresses it before
"${docker_cmd[@]}" compose "${compose_args[@]}" run --rm --no-deps -T --entrypoint sh backend \
  -c 'tar -xzf - -C /app/packages/backend' < "$1"
