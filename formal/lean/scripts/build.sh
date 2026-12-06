#!/usr/bin/env bash
# Lean 試點（formal/lean，issue #2332）：編譯模型、證明與差分測試用的執行檔。
# 編譯失敗＝非零結束碼（CI 紅）；用到 sorry 的定理列出來（CI 的 summary 也寫一份）。
# 編譯通過後跑 scripts/check-proofs.sh：sorry 和 proofs.txt 的清單不同（多一條）、或標「已證」的定理依賴 sorryAx，就失敗。
# CI：.github/workflows/ci.yml 的 scheduled-lean（只在每週排程跑）。筆電上不跑 Lean（擁有者 2026-12-04）。
set -uo pipefail
cd "$(dirname "$0")/.."
log="$(mktemp)"
lake build 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
sorries=$(grep -E "warning: [^:]+:[0-9]+:[0-9]+: declaration uses 'sorry'" "$log" | sed -E "s/^warning: ([^:]+):([0-9]+):.*/\1:\2/" | sort -u)
{
  echo "### Lean：還沒證完（sorry）的定理"
  if [ -z "$sorries" ]; then
    echo "沒有。"
  else
    while IFS=: read -r file line; do
      name=$(sed -n "${line}p" "$file" | sed -E 's/^(theorem|lemma|def) ([^ ]+).*/\2/')
      echo "- \`${name}\`（${file}:${line}）"
    done <<< "$sorries"
  fi
  if [ "$status" -ne 0 ]; then echo; echo "**編譯失敗**（結束碼 ${status}），上面的清單可能不完整。"; fi
} | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
rm -f "$log"
[ "$status" -ne 0 ] && exit "$status"
bash scripts/check-proofs.sh 2>&1 | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
exit "${PIPESTATUS[0]}"
