/-
`scripts/check-proofs.sh` 用：列出 `Onden` 底下每一條定理依賴的公理，一行一條：`AXIOMS <名稱> <公理,…>`。
`sorryAx` 出現在清單裡＝這條定理（直接或間接）用了 `sorry`。
-/
import Onden
import Lean
open Lean Elab Command

#eval show CommandElabM Unit from do
  let env ← getEnv
  let mut lines : Array String := #[]
  for (n, ci) in env.constants.toList do
    let some idx := env.getModuleIdxFor? n | continue
    let some mod := env.header.moduleNames[idx.toNat]? | continue
    unless (`Onden).isPrefixOf mod do continue
    unless ci matches .thmInfo _ do continue
    if n.isInternal then continue
    let axs ← collectAxioms n
    let names := axs.toList.map toString |>.toArray.qsort (· < ·)
    lines := lines.push s!"AXIOMS {n} {String.intercalate "," names.toList}"
  for l in lines.qsort (· < ·) do
    IO.println l
