#!/usr/bin/env bash
# 加入演練：在本機用一份備份，演一次「新裝置加入中心」，在業主真的配對之前，把會讓加入失敗的問題「一次全部」列出來。
# 只在本機執行，從不連線任何遠端主機；只碰拋棄式容器裡名稱以 _drill 結尾的資料庫。
#
#   scripts/join-dry-run.sh <backup-dir | database.dump>
#
# <backup-dir> 是 backup-vps.sh 產生的 manual-<時間戳>/（取其中的 database.dump；有 SHA256SUMS 就先驗證）。
# 步驟：docker/postgres 的拋棄式容器 → pg_restore → 中心這半（本分支的 migration、以擁有者讀出快照）→
#       全新的 PGlite 節點（和桌面版同一種資料庫）逐頁套用 → 列出：被拒的頁、每一張表哪些列／戳記不同（鍵與欄名）、
#       加入最後一步的回答；接著同一個切點的歷史部分（舊版本、它們與現存的頭當作基底的內文）：被拒的頁、哪些版本不同、歷史收尾（摘要）的回答。
#       packages/backend/scripts/joinDryRun.ts 是兩半的本體。
# 中間檔（含筆記內容）放在暫存目錄，結束時刪除；輸出只有 id、欄名、計數，不含筆記內容。
# ONDEN_DRILL_RUN_ARGS：加在拋棄式容器 docker run 上的參數（VPS 的每夜演練用它設記憶體與 CPU 上限，docs/agents/peer-test-centre.md「每夜演練」）。
# 結束碼：0 加入會成功；1 有問題（上面列出）；2 用法或環境問題。
set -euo pipefail

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
backend="$repo/packages/backend"
src=${1:-}
case $src in -h|--help|"") sed -n '2,14p' "${BASH_SOURCE[0]}"; [[ -n $src ]]; exit $? ;; esac
if [[ -d $src ]]; then
  if [[ -f $src/SHA256SUMS ]]; then (cd "$src" && grep ' database.dump$' SHA256SUMS | sha256sum -c --quiet -) || { echo "✗ database.dump 和 SHA256SUMS 對不上" >&2; exit 2; }; fi
  dump="$src/database.dump"
else
  dump=$src
fi
[[ -f $dump ]] || { echo "找不到 $dump" >&2; exit 2; }
dump=$(cd "$(dirname "$dump")" && pwd)/$(basename "$dump")
# docker，連不上就用 podman（同一組指令）
if docker info >/dev/null 2>&1; then engine=docker; elif command -v podman >/dev/null; then engine=podman; else echo "找不到可用的 docker 或 podman" >&2; exit 2; fi

work=$(mktemp -d "${TMPDIR:-/tmp}/onden-join-dry-run.XXXXXX")
# the short hashes the two halves print for key parts that can be content: one salt for this run (comparable within it, not with a guess)
export ONDEN_DRILL_HASH_SALT=${ONDEN_DRILL_HASH_SALT:-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')}
suffix=$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')
container="onden-join-dry-run-$suffix"
dbname="o${suffix}_drill"
pw=$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
# shellcheck disable=SC2329  # runs via trap
# -v: the image keeps its data directory in an anonymous volume, which a plain rm leaves behind (a restored copy, every run)
cleanup() { local rc=$?; "$engine" rm -f -v "$container" >/dev/null 2>&1 || true; rm -rf "$work"; exit "$rc"; }
trap cleanup EXIT
trap 'exit 130' INT TERM

echo "== 拋棄式資料庫"
"$engine" build -q -t onden-drill-postgres:local "$repo/docker/postgres" >/dev/null || { echo "✗ 建置 docker/postgres 失敗" >&2; exit 2; }
read -ra run_args <<<"${ONDEN_DRILL_RUN_ARGS:-}"
"$engine" run -d --name "$container" "${run_args[@]}" -p 127.0.0.1::5432 -v "$dump:/backup.dump:ro,z" -e POSTGRES_PASSWORD="$pw" -e POSTGRES_DB="$dbname" \
  onden-drill-postgres:local postgres -c "shared_preload_libraries=pg_stat_statements" >/dev/null || { echo "✗ 啟動容器失敗" >&2; exit 2; }
for _ in $(seq 1 90); do "$engine" exec "$container" pg_isready -h 127.0.0.1 -U postgres -d "$dbname" >/dev/null 2>&1 && break; sleep 1; done
"$engine" exec "$container" pg_isready -h 127.0.0.1 -U postgres -d "$dbname" >/dev/null 2>&1 || { echo "✗ 資料庫 90 秒內沒有就緒" >&2; exit 2; }
# Nothing is published when ONDEN_DRILL_RUN_ARGS puts the container on an internal network (the VPS's nightly drill, whose node
# joins the container's own network namespace): there it is 5432.
port=$("$engine" port "$container" 5432/tcp 2>/dev/null | head -n1 | sed 's/.*://' || true); port=${port:-5432}

echo "== pg_restore"
"$engine" exec "$container" pg_restore -U postgres -d "$dbname" --no-owner --no-acl --exit-on-error /backup.dump || { echo "✗ pg_restore 失敗" >&2; exit 2; }

status=0
echo "== 中心：migration、讀出快照"
(cd "$backend" && DATABASE_URL="postgres://postgres:$pw@127.0.0.1:$port/$dbname" LOG_LEVEL=warn npx tsx scripts/joinDryRun.ts export "$work") || status=1
[[ -f $work/export.json ]] || { echo "✗ 中心這半沒有讀出快照" >&2; exit 1; }
echo "== 新裝置（PGlite）：逐頁套用、比對"
(cd "$backend" && ONDEN_DB_DRIVER=pglite ONDEN_PGLITE_DIR=memory:// LOG_LEVEL=warn npx tsx scripts/joinDryRun.ts import "$work") || status=1
exit "$status"
