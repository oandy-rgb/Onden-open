#!/usr/bin/env bash
# 守 README 的「已證」（formal/lean，issue #2332）：先 `lake build`，再跑這支。
# 1. 用了 sorry 的定理（看 #print axioms 有沒有 sorryAx，含間接用到）必須和 proofs.txt 的 sorry 列完全相同：
#    多一條就失敗（只准減少）；少一條也失敗，提醒把清單與 README 一起改。
# 2. proofs.txt 的 proved 列：每一條要存在、不依賴 sorryAx。
# 3. 任何定理都只准依賴 propext、Quot.sound、Classical.choice（擋 axiom 宣告與 native_decide 帶進來的公理）。
# 4. 兩種名稱都要出現在 README.md（改名時 README 不會悄悄失效）。
set -uo pipefail
cd "$(dirname "$0")/.."
list=proofs.txt
if ! out=$(lake env lean scripts/Axioms.lean 2>&1); then
  echo "列公理失敗（先跑 lake build）："; echo "$out"; exit 1
fi
fail=0
lines() { grep -v '^$' || true; }

actual_sorry=$(echo "$out" | awk '$1=="AXIOMS" && $3 ~ /(^|,)sorryAx(,|$)/ {print $2}' | sort -u)
listed_sorry=$(awk '$1=="sorry"{print $2}' "$list" | sort -u)
extra=$(comm -23 <(echo "$actual_sorry" | lines) <(echo "$listed_sorry" | lines))
gone=$(comm -13 <(echo "$actual_sorry" | lines) <(echo "$listed_sorry" | lines))
if [ -n "$extra" ]; then
  fail=1; echo "失敗：這些定理用了 sorry，但不在 $list 的 sorry 清單（清單只准減少）："; echo "$extra" | sed 's/^/  - /'
fi
if [ -n "$gone" ]; then
  fail=1; echo "失敗：$list 列為 sorry、實際已經不用 sorry（或已不存在）。證完了就把它改列 proved、改 README："; echo "$gone" | sed 's/^/  - /'
fi

while read -r name; do
  row=$(echo "$out" | awk -v n="$name" '$1=="AXIOMS" && $2==n')
  if [ -z "$row" ]; then
    fail=1; echo "失敗：$list 列為已證的 $name 不存在（改名了？）"
  elif echo "$row" | awk '{exit !($3 ~ /(^|,)sorryAx(,|$)/)}'; then
    fail=1; echo "失敗：$name 標為已證，但依賴 sorryAx"
  fi
done < <(awk '$1=="proved"{print $2}' "$list")

bad=$(echo "$out" | awk '$1=="AXIOMS" { n=split($3,a,","); for(i=1;i<=n;i++) if (a[i]!="" && a[i]!="propext" && a[i]!="Quot.sound" && a[i]!="Classical.choice" && a[i]!="sorryAx") print $2 " 依賴 " a[i] }')
if [ -n "$bad" ]; then
  fail=1; echo "失敗：只准依賴 Lean 內建的公理："; echo "$bad" | sed 's/^/  - /'
fi

while read -r name; do
  short=${name##*.}
  grep -q "\`$short\`" README.md || { fail=1; echo "失敗：$name 沒有出現在 README.md"; }
done < <(awk '$1=="proved" || $1=="sorry" {print $2}' "$list")

proved=$(awk '$1=="proved"' "$list" | wc -l | tr -d ' ')
sorries=$(echo "$actual_sorry" | lines | wc -l | tr -d ' ')
if [ "$fail" -eq 0 ]; then
  echo "已證檢查通過：$proved 條已證（沒有 sorryAx），$sorries 條還是 sorry（和清單相同）。"
fi
exit "$fail"
