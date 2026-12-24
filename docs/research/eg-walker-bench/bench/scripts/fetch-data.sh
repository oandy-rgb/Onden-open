#!/usr/bin/env bash
# 下載論文公開的編輯紀錄到 data/（不進版本庫，見 .gitignore）。固定 commit，來源皆為公開資料。
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data
REF=7287f4bc2c054984838b3582a27b4fea8f6d8161   # josephg/eg-walker-reference
ET=762fa6c51605c88a05ebe5c4b9d4540caca30b97    # josephg/editing-traces
DT=89ae3a0ab8d941a2885e6ec89d094bc9ce9d2922    # josephg/diamond-types
# 每個檔案的雜湊固定住。結束碼分開兩種紅：75＝下載不到（網路或對方的站，不是比對結果錯），65＝拿到的內容和固定的雜湊不同。
SUMS="$(cat <<'END'
261490775da97e1d5ee42caec1b00a873611cdda2d32f50898e8de4d8e62f907  automerge-paper.dt
42c0ff1720c0cad77077e190e36135c9cab9f7bbc266351c0a7fe4981c6a1546  automerge-paper.json.gz
763dbb6aaf7ff9068796294b889a59e7f504baab5bdbfbb395bdc9f853ab1508  clownschool.dt
b53866c8ab53233755a7b6ad60698a66cad041607e95c07056b036f464240b94  clownschool.json.gz
3ed8056ca141b7a513e4d3cc4790e5490869cb440753b0d3a4ddaf4ce18b26ee  ff-raw.json
99b83726485958c19d73fda78699fa0e1dd724ac82351729b3e4691d3ebb7d13  friendsforever.dt
f4c5056f538d1e2a4490c6632558f26bd8d1c4147801bce2ffc2a9674f37a63d  git-makefile-raw.json
a4a94fedd12738110198fc611f5813ff81224b2d110d3c6ba4751acfbe585e83  git-makefile.dt
0d556fdf974f9f5da7fd0336121029c5542220f830ad6e6ca2e93f64af6e3e1f  node_nodecc-raw.json
b0fab32a27d43b2ecdeb0f2f133c39bdc78c0fce496911323f5b4ec87d4814be  node_nodecc.dt
fabf57d955ee61ea1f6d1b6fe5ff3bce226c312ad126d184a9f225ad1bd6e6d9  seph-blog1.dt
43b5d326ca8c9094cd94e28ab66cd2f3073ce2893db959a0388c53f0aed8156d  seph-blog1.json.gz
END
)"
matches() { printf '%s\n' "$SUMS" | grep -F "  $1" | (cd data && sha256sum --check --status); }
get() {
  if [ -s "data/$2" ] && matches "$2"; then return 0; fi
  curl -fsSL --retry 3 --retry-all-errors "https://raw.githubusercontent.com/$1" -o "data/$2.part" || {
    echo "下載不到 $2（不是比對結果錯）：https://raw.githubusercontent.com/$1" >&2; exit 75; }
  mv "data/$2.part" "data/$2"
  matches "$2" || { echo "$2 下載到了，但內容和固定的雜湊不同：刪掉，不拿來比" >&2; rm -f "data/$2"; exit 65; }
}
for t in ff-raw git-makefile-raw node_nodecc-raw; do get "josephg/eg-walker-reference/$REF/testdata/$t.json" "$t.json"; done
get "josephg/editing-traces/$ET/concurrent_traces/clownschool.json.gz" clownschool.json.gz
get "josephg/editing-traces/$ET/sequential_traces/automerge-paper.json.gz" automerge-paper.json.gz
get "josephg/editing-traces/$ET/sequential_traces/seph-blog1.json.gz" seph-blog1.json.gz
for t in automerge-paper seph-blog1 friendsforever clownschool git-makefile node_nodecc; do get "josephg/diamond-types/$DT/benchmark_data/$t.dt" "$t.dt"; done
ls -la data
