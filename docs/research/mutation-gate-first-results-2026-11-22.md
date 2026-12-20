# 變異閘門第一次盤點：current main 受保護檔上活下來的變異（2026-11-22）

> 狀態：歷史紀錄（寫於 2026-11-22） 行號是寫作當時（origin/main 41f93ae2）的，現況以程式為準。

這是 `npm run mutation:gate -- --full` 對 `scripts/mutation-hot-files.json` 每一行跑一次的原始結果，給審查者看。**沒有修任何產品程式，也沒有加任何例外**（`scripts/mutation-exceptions-baseline.json` 是空的）：
下面每一項都是「沒有任何閘門用的測試殺得掉它」，其中多少是真缺口、多少是等價變異，要審查者逐項判斷。

怎麼讀：
- 「存活」＝改了之後閘門用的純測試（`vitest.mutation.changedLines.config.ts`）全綠；「無測試涵蓋」＝那一行沒有任何閘門測試執行到。
- 閘門只用不碰資料庫的測試。`rules/space.ts` 的 114 個「無測試涵蓋」就是這個原因：它的測試是整合測試（`stampedBundle*.integration`），不在這個 job 裡。這是閘門的邊界，不一定是缺測試；但在這個 job 看來，這一檔改到的每一行都會失敗，直到有純測試或例外。
- 同一行常有幾個變異（例如 `>` 變 `>=`、`<=`、`true`）。鍵格式與例外清單規則見 `docs/agents/testing.md`。
- 計數是用 `2` 個模擬種子（`STAMPED_SIM_SEEDS=2`）跑的，和 `npm test` 的 5 個不同；多種子可能再殺掉少數。

全部：產生 5132，殺掉 3399，存活 1233，無測試涵蓋 399，其他（編譯錯誤等）101；用時 6240 秒（4 核，一次跑完）。

| 檔案 | 存活 | 無測試涵蓋 |
| --- | ---: | ---: |
| `packages/backend/src/services/aiSuggestionBlocks.ts` | 114 | 16 |
| `packages/backend/src/services/eventLog/bodyMerge.ts` | 65 | 7 |
| `packages/backend/src/services/eventLog/bodyMergeLoss.ts` | 85 | 11 |
| `packages/backend/src/services/eventLog/bodyMergeMoves.ts` | 413 | 98 |
| `packages/backend/src/services/eventLog/bodyPatch.ts` | 4 | 1 |
| `packages/backend/src/spine/stampedMerge/anchorUnit.ts` | 85 | 23 |
| `packages/backend/src/spine/stampedMerge/body.ts` | 64 | 6 |
| `packages/backend/src/spine/stampedMerge/rows.ts` | 116 | 20 |
| `packages/backend/src/spine/stampedMerge/rules/focus.ts` | 7 | 0 |
| `packages/backend/src/spine/stampedMerge/rules/functionRefs.ts` | 3 | 5 |
| `packages/backend/src/spine/stampedMerge/rules/moveCycle.ts` | 8 | 0 |
| `packages/backend/src/spine/stampedMerge/rules/names.ts` | 9 | 9 |
| `packages/backend/src/spine/stampedMerge/rules/permission.ts` | 4 | 0 |
| `packages/backend/src/spine/stampedMerge/rules/place.ts` | 11 | 0 |
| `packages/backend/src/spine/stampedMerge/rules/space.ts` | 0 | 114 |
| `packages/backend/src/spine/stampedMerge/rules/trash.ts` | 16 | 33 |
| `packages/backend/src/spine/stampedMerge/store.ts` | 75 | 0 |
| `packages/backend/src/spine/stampedMerge/unit.ts` | 43 | 5 |
| `packages/markdown/src/childOrder.ts` | 10 | 23 |
| `packages/markdown/src/jsonMerge.ts` | 25 | 6 |
| `packages/markdown/src/orderKey.ts` | 76 | 22 |

## `packages/backend/src/services/aiSuggestionBlocks.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 57 | 存活 | StringLiteral | `"the proposed change is too large to review place by place"` → `""` |
| 58 | 存活 | StringLiteral | `"suggestion_too_large"` → `""` |
| 59 | 存活 | StringLiteral | `"SuggestionTooLargeError"` → `""` |
| 73 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 89 | 存活 | ConditionalExpression | `at === undefined` → `false` |
| 90 | 存活 | ConditionalExpression | `at !== undefined` → `true` |
| 91 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 96 | 存活 | StringLiteral | `"\n\n"` → `""` |
| 96 | 存活 | ConditionalExpression | `p.kind === "listItem"` → `true` |
| 101 | 存活 | OptionalChaining | `after.match(/\n/g)?.length` → `after.match(/\n/g).length` |
| 105 | 存活 | ConditionalExpression | `prev.kind === "listItem" \|\| prev.kind === "quote"` → `true` |
| 110 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 110 | 存活 | StringLiteral | `"\n"` → `""` |
| 110 | 存活 | Regex | `/ +$/` → `/ +/` |
| 110 | 存活 | Regex | `/ +$/` → `/ $/` |
| 110 | 存活 | Regex | `/ {2,}$/` → `/ {2,}/` |
| 110 | 存活 | Regex | `/\r$/` → `/\r/` |
| 116 | 存活 | ConditionalExpression | `r.new !== null` → `true` |
| 120 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 121 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 122 | 存活 | UnaryOperator | `-1` → `+1` |
| 122 | 存活 | ArrayDeclaration | `new Array<number>(paired.length)` → `new Array()` |
| 126 | 存活 | EqualityOperator | `tails[mid]! < rank` → `tails[mid]! <= rank` |
| 129 | 存活 | ConditionalExpression | `lo > 0` → `true` |
| 129 | 存活 | EqualityOperator | `lo > 0` → `lo >= 0` |
| 132 | 存活 | UnaryOperator | `-1` → `+1` |
| 144 | 存活 | StringLiteral | `"\n"` → `""` |
| 147 | 存活 | ConditionalExpression | `newer.length > MAX_PARAGRAPHS` → `false` |
| 147 | 存活 | EqualityOperator | `newer.length > MAX_PARAGRAPHS` → `newer.length >= MAX_PARAGRAPHS` |
| 147 | 存活 | EqualityOperator | `older.length > MAX_PARAGRAPHS` → `older.length >= MAX_PARAGRAPHS` |
| 151 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 151 | 無涵蓋 | BooleanLiteral | `false` → `true` |
| 158 | 存活 | BlockStatement | `{ const j = newIndexOf.get(p)!; return j > 0 && isLazy(newer[j - 1]!, p, afterOf(proposed, newer, j - 1)); }` → `{}` |
| 160 | 存活 | ConditionalExpression | `j > 0 && isLazy(newer[j - 1]!, p, afterOf(proposed, newer, j - 1))` → `false` |
| 169 | 存活 | BooleanLiteral | `true` → `false` |
| 170 | 存活 | BooleanLiteral | `true` → `false` |
| 171 | 存活 | BooleanLiteral | `false` → `true` |
| 174 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 175 | 存活 | EqualityOperator | `anchor !== null` → `anchor === null` |
| 175 | 存活 | ConditionalExpression | `anchor !== null` → `true` |
| 175 | 存活 | ConditionalExpression | `anchor !== null && firstAfterAnchor` → `true` |
| 175 | 存活 | LogicalOperator | `anchor !== null && firstAfterAnchor` → `anchor !== null \|\| firstAfterAnchor` |
| 175 | 存活 | LogicalOperator | `anchor !== null && firstAfterAnchor && j > 0` → `anchor !== null && firstAfterAnchor \|\| j > 0` |
| 175 | 存活 | ConditionalExpression | `anchor !== null && firstAfterAnchor && j > 0 && isLazy(newer[j - 1]!, p, before)` → `true` |
| 175 | 存活 | ConditionalExpression | `anchor !== null && firstAfterAnchor && j > 0 && isLazy(newer[j - 1]!, p, before)` → `false` |
| 175 | 存活 | ConditionalExpression | `j > 0` → `true` |
| 175 | 存活 | EqualityOperator | `j > 0` → `j <= 0` |
| 175 | 存活 | EqualityOperator | `j > 0` → `j >= 0` |
| 176 | 存活 | LogicalOperator | `anchor && !anchorHasNext` → `anchor \|\| !anchorHasNext` |
| 176 | 存活 | ConditionalExpression | `before !== defaultAfter(anchor) \|\| leadLazy` → `true` |
| 176 | 存活 | ConditionalExpression | `j > 0` → `true` |
| 176 | 存活 | EqualityOperator | `j > 0` → `j >= 0` |
| 177 | 存活 | ConditionalExpression | `anchor` → `true` |
| 177 | 存活 | ConditionalExpression | `anchor` → `false` |
| 177 | 存活 | BooleanLiteral | `false` → `true` |
| 177 | 存活 | BooleanLiteral | `true` → `false` |
| 177 | 存活 | BlockStatement | `{ anchorHasNext = true; firstAfterAnchor = false; }` → `{}` |
| 180 | 存活 | BooleanLiteral | `false` → `true` |
| 188 | 存活 | BooleanLiteral | `true` → `false` |
| 190 | 存活 | ConditionalExpression | `oi < older.length - 1` → `false` |
| 197 | 存活 | StringLiteral | `"changed"` → `""` |
| 197 | 存活 | ConditionalExpression | `row.kind === "changed"` → `false` |
| 212 | 存活 | ConditionalExpression | `trusted \|\| hasBlankLine(gap)` → `false` |
| 212 | 存活 | LogicalOperator | `trusted \|\| hasBlankLine(gap)` → `trusted && hasBlankLine(gap)` |
| 214 | 存活 | OptionalChaining | `first?.text` → `first.text` |
| 214 | 存活 | ConditionalExpression | `first?.text === before` → `true` |
| 214 | 存活 | ConditionalExpression | `rest.length === 0` → `true` |
| 214 | 存活 | ConditionalExpression | `rest.length === 0 && first?.text === before` → `true` |
| 214 | 存活 | LogicalOperator | `rest.length === 0 && first?.text === before` → `rest.length === 0 \|\| first?.text === before` |
| 214 | 存活 | LogicalOperator | `rest.length === 0 && first?.text === before && second?.text === after` → `rest.length === 0 && first?.text === before \|\| second?.text === after` |
| 214 | 存活 | OptionalChaining | `second?.text` → `second.text` |
| 214 | 存活 | ConditionalExpression | `second?.text === after` → `true` |
| 215 | 存活 | StringLiteral | `"quote"` → `""` |
| 215 | 存活 | ConditionalExpression | `first!.kind === "quote"` → `false` |
| 234 | 存活 | ConditionalExpression | `item.kind === "insert"` → `true` |
| 242 | 存活 | UnaryOperator | `-1` → `+1` |
| 243 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 243 | 無涵蓋 | StringLiteral | `"\n"` → `""` |
| 243 | 無涵蓋 | StringLiteral | `"\n\n"` → `""` |
| 243 | 無涵蓋 | ArrowFunction | `(u, k) => u.text + (k < added.length - 1 ? u.after \|\| "\n\n" : "\n")` → `() => undefined` |
| 243 | 無涵蓋 | ArithmeticOperator | `added.length - 1` → `added.length + 1` |
| 243 | 無涵蓋 | ConditionalExpression | `k < added.length - 1` → `true` |
| 243 | 無涵蓋 | ConditionalExpression | `k < added.length - 1` → `false` |
| 243 | 無涵蓋 | EqualityOperator | `k < added.length - 1` → `k <= added.length - 1` |
| 243 | 無涵蓋 | EqualityOperator | `k < added.length - 1` → `k >= added.length - 1` |
| 243 | 無涵蓋 | ConditionalExpression | `u.after \|\| "\n\n"` → `true` |
| 243 | 無涵蓋 | ConditionalExpression | `u.after \|\| "\n\n"` → `false` |
| 243 | 無涵蓋 | LogicalOperator | `u.after \|\| "\n\n"` → `u.after && "\n\n"` |
| 243 | 無涵蓋 | ArithmeticOperator | `u.text + (k < added.length - 1 ? u.after \|\| "\n\n" : "\n")` → `u.text - (k < added.length - 1 ? u.after \|\| "\n\n" : "\n")` |
| 256 | 存活 | StringLiteral | `"frontmatter"` → `""` |
| 256 | 存活 | ArrowFunction | `(u) => splitParagraphs(u.text)[0]?.kind === "frontmatter"` → `() => undefined` |
| 256 | 存活 | OptionalChaining | `splitParagraphs(u.text)[0]?.kind` → `splitParagraphs(u.text)[0].kind` |
| 256 | 存活 | ConditionalExpression | `splitParagraphs(u.text)[0]?.kind === "frontmatter"` → `false` |
| 257 | 存活 | MethodExpression | `atStart.filter((u) => !aboveFrontMatter.includes(u))` → `atStart` |
| 257 | 存活 | ConditionalExpression | `first.kind === "frontmatter"` → `true` |
| 258 | 存活 | StringLiteral | `"none"` → `""` |
| 263 | 存活 | ArithmeticOperator | `entries.length - 1` → `entries.length + 1` |
| 264 | 存活 | BooleanLiteral | `!hasBlankLine(before.gap)` → `hasBlankLine(before.gap)` |
| 264 | 存活 | ConditionalExpression | `own?.leadLazy && before && !hasBlankLine(before.gap)` → `false` |
| 265 | 存活 | StringLiteral | `"base"` → `""` |
| 265 | 存活 | StringLiteral | `"none"` → `""` |
| 270 | 存活 | ConditionalExpression | `entries.length > 0 && entries[entries.length - 1]!.baseIndex === i` → `true` |
| 270 | 存活 | ConditionalExpression | `entries[entries.length - 1]!.baseIndex === i` → `true` |
| 271 | 存活 | ConditionalExpression | `k === 0` → `true` |
| 271 | 存活 | ConditionalExpression | `k === 0 && anchorEntry` → `true` |
| 271 | 存活 | LogicalOperator | `k === 0 && anchorEntry` → `k === 0 \|\| anchorEntry` |
| 272 | 存活 | StringLiteral | `"none"` → `""` |
| 272 | 存活 | ConditionalExpression | `i === paragraphs.length - 1` → `true` |
| 273 | 存活 | BooleanLiteral | `!hasBlankLine(anchorEntry.gap)` → `hasBlankLine(anchorEntry.gap)` |
| 273 | 存活 | ConditionalExpression | `u.leadLazy && !hasBlankLine(anchorEntry.gap)` → `true` |
| 273 | 存活 | ConditionalExpression | `u.leadLazy && !hasBlankLine(anchorEntry.gap)` → `false` |
| 273 | 存活 | LogicalOperator | `u.leadLazy && !hasBlankLine(anchorEntry.gap)` → `u.leadLazy \|\| !hasBlankLine(anchorEntry.gap)` |
| 275 | 存活 | StringLiteral | `"none"` → `""` |
| 278 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 278 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 278 | 存活 | OptionalChaining | `splitParagraphs(e.text)[0]?.blockId` → `splitParagraphs(e.text)[0].blockId` |
| 280 | 存活 | EqualityOperator | `e.baseIndex >= 0` → `e.baseIndex > 0` |
| 280 | 存活 | ConditionalExpression | `e.baseIndex >= 0` → `false` |
| 282 | 存活 | OptionalChaining | `added?.blockId` → `added.blockId` |
| 282 | 存活 | ConditionalExpression | `e.moved && added?.blockId` → `true` |
| 282 | 存活 | LogicalOperator | `e.moved && added?.blockId` → `e.moved \|\| added?.blockId` |
| 285 | 存活 | ArrowFunction | `(p, j) => (j > 0 && isLazy(paragraphs[j - 1]!, p, gapAfter(j - 1)) ? [j] : [])` → `() => undefined` |
| 285 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 285 | 存活 | ArrayDeclaration | `[j]` → `[]` |
| 285 | 存活 | ConditionalExpression | `j > 0 && isLazy(paragraphs[j - 1]!, p, gapAfter(j - 1))` → `false` |
| 289 | 存活 | StringLiteral | `"base"` → `""` |
| 289 | 存活 | ArithmeticOperator | `e.baseIndex + 1` → `e.baseIndex - 1` |
| 289 | 存活 | ConditionalExpression | `e.trust === "base" && next.baseIndex === e.baseIndex + 1 && next.untouched === true` → `false` |
| 289 | 存活 | BooleanLiteral | `true` → `false` |
| 290 | 存活 | StringLiteral | `"\r\n"` → `""` |

## `packages/backend/src/services/eventLog/bodyMerge.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 56 | 存活 | Regex | `/[^\n]*\n\|[^\n]+$/g` → `/[^\n]*\n\|[^\n]+/g` |
| 70 | 存活 | EqualityOperator | `k < text.length` → `k <= text.length` |
| 75 | 存活 | ConditionalExpression | `inB.get(b[j]!) === 1` → `true` |
| 75 | 存活 | EqualityOperator | `j < b.length` → `j <= b.length` |
| 77 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 78 | 存活 | EqualityOperator | `i < a.length` → `i <= a.length` |
| 83 | 存活 | ArrayDeclaration | `new Array(pairs.length)` → `new Array()` |
| 86 | 存活 | EqualityOperator | `pairs[tails[mid]!]![1] < j` → `pairs[tails[mid]!]![1] <= j` |
| 87 | 存活 | ConditionalExpression | `lo > 0` → `true` |
| 87 | 存活 | EqualityOperator | `lo > 0` → `lo >= 0` |
| 92 | 存活 | ConditionalExpression | `anchors.length === 0` → `false` |
| 144 | 存活 | ConditionalExpression | `empty(x)` → `false` |
| 144 | 無涵蓋 | ConditionalExpression | `x.start < y.end` → `true` |
| 144 | 無涵蓋 | EqualityOperator | `x.start < y.end` → `x.start <= y.end` |
| 144 | 無涵蓋 | EqualityOperator | `x.start < y.end` → `x.start >= y.end` |
| 144 | 存活 | ConditionalExpression | `y.start < x.start && x.start < y.end` → `false` |
| 145 | 存活 | ConditionalExpression | `empty(y)` → `false` |
| 145 | 存活 | ConditionalExpression | `x.start < y.start` → `true` |
| 145 | 存活 | EqualityOperator | `x.start < y.start` → `x.start <= y.start` |
| 146 | 存活 | ConditionalExpression | `x.start < y.end` → `true` |
| 146 | 存活 | EqualityOperator | `x.start < y.end` → `x.start <= y.end` |
| 180 | 存活 | EqualityOperator | `byPosition(mine[m]!, theirs[t]!) <= 0` → `byPosition(mine[m]!, theirs[t]!) < 0` |
| 206 | 存活 | BooleanLiteral | `false` → `true` |
| 207 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 207 | 存活 | Regex | `/\r?\n$/` → `/\r?\n/` |
| 214 | 存活 | UnaryOperator | `-1` → `+1` |
| 214 | 存活 | MethodExpression | `shared.slice(from)` → `shared` |
| 218 | 存活 | MethodExpression | `Math.min(shared.length, 64)` → `Math.max(shared.length, 64)` |
| 218 | 存活 | ConditionalExpression | `closed(from)` → `true` |
| 218 | 存活 | ConditionalExpression | `closed(from)` → `false` |
| 218 | 存活 | ConditionalExpression | `from < Math.min(shared.length, 64)` → `false` |
| 218 | 存活 | EqualityOperator | `from < Math.min(shared.length, 64)` → `from <= Math.min(shared.length, 64)` |
| 218 | 存活 | EqualityOperator | `from < Math.min(shared.length, 64)` → `from >= Math.min(shared.length, 64)` |
| 218 | 無涵蓋 | UpdateOperator | `from++` → `from--` |
| 240 | 無涵蓋 | BooleanLiteral | `false` → `true` |
| 241 | 存活 | MethodExpression | `Math.min(ours.length, other.length)` → `Math.max(ours.length, other.length)` |
| 243 | 存活 | ConditionalExpression | `head < max` → `true` |
| 243 | 存活 | EqualityOperator | `head < max` → `head <= max` |
| 245 | 存活 | EqualityOperator | `tail < max - head` → `tail <= max - head` |
| 247 | 存活 | MethodExpression | `ours.slice(0, head)` → `ours` |
| 248 | 存活 | ConditionalExpression | `head > 0` → `true` |
| 248 | 存活 | EqualityOperator | `head > 0` → `head >= 0` |
| 257 | 存活 | EqualityOperator | `ours.join("") < other.join("")` → `ours.join("") <= other.join("")` |
| 260 | 存活 | EqualityOperator | `a.join("") < b.join("")` → `a.join("") <= b.join("")` |
| 261 | 存活 | OptionalChaining | `around?.before` → `around.before` |
| 263 | 存活 | ConditionalExpression | `around && first.length > 0` → `true` |
| 263 | 存活 | LogicalOperator | `around && first.length > 0` → `around \|\| first.length > 0` |
| 263 | 存活 | ConditionalExpression | `around && first.length > 0 && second.length > 0` → `true` |
| 263 | 存活 | LogicalOperator | `around && first.length > 0 && second.length > 0` → `around && first.length > 0 \|\| second.length > 0` |
| 263 | 存活 | ConditionalExpression | `first.length > 0` → `true` |
| 263 | 存活 | EqualityOperator | `first.length > 0` → `first.length >= 0` |
| 263 | 存活 | ConditionalExpression | `second.length > 0` → `true` |
| 263 | 存活 | EqualityOperator | `second.length > 0` → `second.length >= 0` |
| 264 | 存活 | ConditionalExpression | `before === undefined && after === undefined` → `false` |
| 283 | 存活 | ArithmeticOperator | `base.length + incoming.length` → `base.length - incoming.length` |
| 283 | 存活 | ArithmeticOperator | `base.length + incoming.length + current.length` → `base.length + incoming.length - current.length` |
| 283 | 存活 | EqualityOperator | `base.length + incoming.length + current.length > CHAR_MERGE_MAX` → `base.length + incoming.length + current.length >= CHAR_MERGE_MAX` |
| 283 | 存活 | ConditionalExpression | `base.length + incoming.length + current.length > CHAR_MERGE_MAX` → `false` |
| 296 | 存活 | ConditionalExpression | `current === base` → `false` |
| 296 | 存活 | ConditionalExpression | `incoming === current` → `false` |
| 296 | 存活 | ConditionalExpression | `incoming === current \|\| current === base` → `false` |
| 296 | 存活 | LogicalOperator | `incoming === current \|\| current === base` → `incoming === current && current === base` |
| 297 | 存活 | ConditionalExpression | `incoming === base` → `false` |
| 323 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 323 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 323 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 327 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 327 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 332 | 存活 | StringLiteral | `"\n"` → `""` |
| 332 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 332 | 存活 | MethodExpression | `text.endsWith("\n")` → `text.startsWith("\n")` |
| 332 | 無涵蓋 | MethodExpression | `text.slice(0, -1)` → `text` |

## `packages/backend/src/services/eventLog/bodyMergeLoss.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 5 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 5 | 存活 | Regex | `/\s+/g` → `/\s/g` |
| 7 | 存活 | BlockStatement | `{ let k = 0; for (let i = 0; i < hay.length && k < needle.length; i++) if (hay[i] === needle[k]) k++; return k === needl…` → `{}` |
| 9 | 存活 | ConditionalExpression | `hay[i] === needle[k]` → `true` |
| 9 | 存活 | ConditionalExpression | `hay[i] === needle[k]` → `false` |
| 9 | 存活 | EqualityOperator | `hay[i] === needle[k]` → `hay[i] !== needle[k]` |
| 9 | 存活 | EqualityOperator | `i < hay.length` → `i <= hay.length` |
| 9 | 存活 | EqualityOperator | `i < hay.length` → `i >= hay.length` |
| 9 | 存活 | ConditionalExpression | `i < hay.length && k < needle.length` → `false` |
| 9 | 存活 | ConditionalExpression | `k < needle.length` → `true` |
| 9 | 存活 | EqualityOperator | `k < needle.length` → `k <= needle.length` |
| 9 | 存活 | EqualityOperator | `k < needle.length` → `k >= needle.length` |
| 9 | 無涵蓋 | UpdateOperator | `k++` → `k--` |
| 10 | 存活 | ConditionalExpression | `k === needle.length` → `false` |
| 14 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 14 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 14 | 存活 | StringLiteral | `"\n"` → `""` |
| 14 | 存活 | Regex | `/\r$/` → `/\r/` |
| 14 | 存活 | ConditionalExpression | `l !== ""` → `true` |
| 14 | 存活 | MethodExpression | `l.replace(/\r$/, "").trim()` → `l.replace(/\r$/, "")` |
| 14 | 存活 | MethodExpression | `text.split("\n").map((l) => l.replace(/\r$/, "").trim()).filter((l) => l !== "")` → `text.split("\n").map(l => l.replace(/\r$/, "").trim())` |
| 27 | 存活 | BlockStatement | `{ // t's characters are still in the merged text (as is, or merged into a line both sides changed) const s = sq(t); if (…` → `{}` |
| 29 | 存活 | ConditionalExpression | `docM.includes(s)` → `false` |
| 29 | 無涵蓋 | BooleanLiteral | `true` → `false` |
| 30 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 30 | 存活 | ConditionalExpression | `M[i + 1] === undefined` → `true` |
| 30 | 存活 | ArithmeticOperator | `sq(m) + (M[i + 1] === undefined ? "" : sq(M[i + 1]!))` → `sq(m) - (M[i + 1] === undefined ? "" : sq(M[i + 1]!))` |
| 31 | 存活 | ArrowFunction | `(m) => subsequence(s, m)` → `() => undefined` |
| 31 | 存活 | ArrowFunction | `(m) => subsequence(s, sq(m))` → `() => undefined` |
| 31 | 存活 | MethodExpression | `M.some((m) => subsequence(s, sq(m)))` → `M.every(m => subsequence(s, sq(m)))` |
| 31 | 存活 | ConditionalExpression | `M.some((m) => subsequence(s, sq(m))) \|\| pairs.some((m) => subsequence(s, m))` → `false` |
| 31 | 存活 | LogicalOperator | `M.some((m) => subsequence(s, sq(m))) \|\| pairs.some((m) => subsequence(s, m))` → `M.some(m => subsequence(s, sq(m))) && pairs.some(m => subsequence(s, m))` |
| 31 | 存活 | MethodExpression | `pairs.some((m) => subsequence(s, m))` → `pairs.every(m => subsequence(s, m))` |
| 35 | 存活 | ArithmeticOperator | `Math.floor(n / 2) - 5` → `Math.floor(n / 2) + 5` |
| 35 | 存活 | MethodExpression | `Math.max(0, i)` → `Math.min(0, i)` |
| 35 | 存活 | MethodExpression | `Math.max(0, i)` → `Math.min(0, i)` |
| 35 | 存活 | ArithmeticOperator | `Math.max(0, i) + 10` → `Math.max(0, i) - 10` |
| 35 | 存活 | ArrayDeclaration | `[0, Math.floor(n / 2) - 5, n - 10]` → `[]` |
| 35 | 存活 | MethodExpression | `[0, Math.floor(n / 2) - 5, n - 10].every((i) => n < 10 \|\| !docB.includes(x.slice(Math.max(0, i), Math.max(0, i) + 10)))` → `[0, Math.floor(n / 2) - 5, n - 10].some(i => n < 10 \|\| !docB.includes(x.slice(Math.max(0, i), Math.max(0, i) + 10)))` |
| 35 | 存活 | ConditionalExpression | `n < 10` → `false` |
| 35 | 存活 | EqualityOperator | `n < 10` → `n <= 10` |
| 35 | 存活 | EqualityOperator | `n < 10` → `n >= 10` |
| 35 | 存活 | ConditionalExpression | `n < 10 \|\| !docB.includes(x.slice(Math.max(0, i), Math.max(0, i) + 10))` → `true` |
| 35 | 存活 | MethodExpression | `x.slice(Math.max(0, i), Math.max(0, i) + 10)` → `x` |
| 39 | 無涵蓋 | ConditionalExpression | `Math.sign(dI) === Math.sign(dC)` → `true` |
| 39 | 無涵蓋 | EqualityOperator | `Math.sign(dI) === Math.sign(dC)` → `Math.sign(dI) !== Math.sign(dC)` |
| 39 | 存活 | ConditionalExpression | `dC !== 0` → `true` |
| 39 | 存活 | EqualityOperator | `dC !== 0` → `dC === 0` |
| 39 | 存活 | ConditionalExpression | `dI !== 0` → `true` |
| 39 | 存活 | EqualityOperator | `dI !== 0` → `dI === 0` |
| 39 | 存活 | ConditionalExpression | `dI !== 0 && dC !== 0` → `true` |
| 39 | 存活 | LogicalOperator | `dI !== 0 && dC !== 0` → `dI !== 0 \|\| dC !== 0` |
| 39 | 存活 | ConditionalExpression | `dI !== 0 && dC !== 0 && Math.sign(dI) === Math.sign(dC)` → `true` |
| 39 | 存活 | ConditionalExpression | `dI !== 0 && dC !== 0 && Math.sign(dI) === Math.sign(dC)` → `false` |
| 39 | 存活 | LogicalOperator | `dI !== 0 && dC !== 0 && Math.sign(dI) === Math.sign(dC)` → `dI !== 0 && dC !== 0 \|\| Math.sign(dI) === Math.sign(dC)` |
| 40 | 無涵蓋 | ConditionalExpression | `Math.abs(dI) > Math.abs(dC)` → `true` |
| 40 | 無涵蓋 | ConditionalExpression | `Math.abs(dI) > Math.abs(dC)` → `false` |
| 40 | 無涵蓋 | EqualityOperator | `Math.abs(dI) > Math.abs(dC)` → `Math.abs(dI) >= Math.abs(dC)` |
| 40 | 無涵蓋 | EqualityOperator | `Math.abs(dI) > Math.abs(dC)` → `Math.abs(dI) <= Math.abs(dC)` |
| 41 | 無涵蓋 | ArrayDeclaration | `[lo, sum]` → `[]` |
| 41 | 存活 | ConditionalExpression | `lo < sum` → `true` |
| 41 | 存活 | ConditionalExpression | `lo < sum` → `false` |
| 41 | 存活 | EqualityOperator | `lo < sum` → `lo <= sum` |
| 41 | 存活 | EqualityOperator | `lo < sum` → `lo >= sum` |
| 43 | 存活 | ConditionalExpression | `dC > 0` → `false` |
| 43 | 存活 | EqualityOperator | `dC > 0` → `dC >= 0` |
| 43 | 存活 | EqualityOperator | `dC > 0` → `dC <= 0` |
| 43 | 存活 | EqualityOperator | `dI > 0` → `dI >= 0` |
| 43 | 存活 | ConditionalExpression | `dI > 0 \|\| dC > 0` → `true` |
| 43 | 存活 | ConditionalExpression | `got < min` → `true` |
| 43 | 存活 | EqualityOperator | `got < min` → `got <= min` |
| 43 | 存活 | ConditionalExpression | `got < min && (dI > 0 \|\| dC > 0)` → `true` |
| 43 | 存活 | LogicalOperator | `got < min && (dI > 0 \|\| dC > 0)` → `got < min \|\| dI > 0 \|\| dC > 0` |
| 43 | 存活 | ConditionalExpression | `got < min && (dI > 0 \|\| dC > 0) && wholeNew(t)` → `true` |
| 43 | 存活 | LogicalOperator | `got < min && (dI > 0 \|\| dC > 0) && wholeNew(t)` → `got < min && (dI > 0 \|\| dC > 0) \|\| wholeNew(t)` |
| 43 | 存活 | LogicalOperator | `got < min && (dI > 0 \|\| dC > 0) && wholeNew(t) && !present(t)` → `got < min && (dI > 0 \|\| dC > 0) && wholeNew(t) \|\| !present(t)` |
| 44 | 存活 | ConditionalExpression | `dC <= 0` → `true` |
| 44 | 存活 | ConditionalExpression | `dI <= 0` → `true` |
| 46 | 存活 | ArrayDeclaration | `[...B, ...I, ...C]` → `[]` |
| 47 | 存活 | ArrayDeclaration | `[sq(base), sq(incoming), sq(current)]` → `[]` |
| 48 | 存活 | BooleanLiteral | `!cB.has(x)` → `cB.has(x)` |
| 48 | 存活 | BooleanLiteral | `!cB.has(x)` → `cB.has(x)` |
| 48 | 存活 | ArrowFunction | `(x) => !cB.has(x)` → `() => undefined` |
| 48 | 存活 | ArrowFunction | `(x) => !cB.has(x)` → `() => undefined` |
| 48 | 存活 | MethodExpression | `C.filter((x) => !cB.has(x))` → `C` |
| 48 | 存活 | MethodExpression | `I.filter((x) => !cB.has(x))` → `I` |
| 50 | 存活 | ConditionalExpression | `known.has(m)` → `false` |
| 52 | 存活 | ArrowFunction | `(d) => d.includes(s)` → `() => undefined` |
| 52 | 存活 | ConditionalExpression | `docs.some((d) => d.includes(s))` → `false` |
| 52 | 存活 | MethodExpression | `docs.some((d) => d.includes(s))` → `docs.every(d => d.includes(s))` |
| 53 | 無涵蓋 | ArrowFunction | `(a) => subsequence(sq(a), s)` → `() => undefined` |
| 53 | 存活 | ArrowFunction | `(a) => subsequence(sq(a), s)` → `() => undefined` |
| 53 | 無涵蓋 | MethodExpression | `addedC.some((a) => subsequence(sq(a), s))` → `addedC.every(a => subsequence(sq(a), s))` |
| 53 | 存活 | MethodExpression | `addedI.some((a) => subsequence(sq(a), s))` → `addedI.every(a => subsequence(sq(a), s))` |
| 53 | 存活 | ConditionalExpression | `addedI.some((a) => subsequence(sq(a), s)) && addedC.some((a) => subsequence(sq(a), s))` → `false` |
| 53 | 存活 | LogicalOperator | `addedI.some((a) => subsequence(sq(a), s)) && addedC.some((a) => subsequence(sq(a), s))` → `addedI.some(a => subsequence(sq(a), s)) \|\| addedC.some(a => subsequence(sq(a), s))` |

## `packages/backend/src/services/eventLog/bodyMergeMoves.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 41 | 存活 | BlockStatement | `{ const g = (u: Unit) => (u.grams ??= (() => { const sq = u.key.replace(/\s+/g, ""); return { sq, n: Math.max(0, sq.leng…` → `{}` |
| 42 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 42 | 存活 | Regex | `/\s+/g` → `/\s/g` |
| 42 | 存活 | Regex | `/\s+/g` → `/\S+/g` |
| 42 | 存活 | MethodExpression | `Math.max(0, sq.length - 1)` → `Math.min(0, sq.length - 1)` |
| 42 | 存活 | ArithmeticOperator | `sq.length - 1` → `sq.length + 1` |
| 42 | 存活 | ObjectLiteral | `{ sq, n: Math.max(0, sq.length - 1), map: bigrams(sq) }` → `{}` |
| 44 | 存活 | ConditionalExpression | `x.sq === y.sq` → `true` |
| 44 | 存活 | ConditionalExpression | `x.sq === y.sq` → `false` |
| 44 | 存活 | EqualityOperator | `x.sq === y.sq` → `x.sq !== y.sq` |
| 45 | 存活 | ConditionalExpression | `x.sq.length < 2` → `false` |
| 45 | 存活 | EqualityOperator | `x.sq.length < 2` → `x.sq.length >= 2` |
| 45 | 存活 | EqualityOperator | `x.sq.length < 2` → `x.sq.length <= 2` |
| 45 | 存活 | ConditionalExpression | `x.sq.length < 2 \|\| y.sq.length < 2` → `true` |
| 45 | 存活 | ConditionalExpression | `x.sq.length < 2 \|\| y.sq.length < 2` → `false` |
| 45 | 存活 | LogicalOperator | `x.sq.length < 2 \|\| y.sq.length < 2` → `x.sq.length < 2 && y.sq.length < 2` |
| 45 | 存活 | ConditionalExpression | `y.sq.length < 2` → `false` |
| 45 | 存活 | EqualityOperator | `y.sq.length < 2` → `y.sq.length <= 2` |
| 45 | 存活 | EqualityOperator | `y.sq.length < 2` → `y.sq.length >= 2` |
| 47 | 存活 | ConditionalExpression | `x.map.size <= y.map.size` → `true` |
| 47 | 存活 | ConditionalExpression | `x.map.size <= y.map.size` → `false` |
| 47 | 存活 | EqualityOperator | `x.map.size <= y.map.size` → `x.map.size < y.map.size` |
| 47 | 存活 | EqualityOperator | `x.map.size <= y.map.size` → `x.map.size > y.map.size` |
| 48 | 存活 | MethodExpression | `Math.min(n, big.get(k) ?? 0)` → `Math.max(n, big.get(k) ?? 0)` |
| 48 | 存活 | LogicalOperator | `big.get(k) ?? 0` → `big.get(k) && 0` |
| 48 | 存活 | AssignmentOperator | `hit += Math.min(n, big.get(k) ?? 0)` → `hit -= Math.min(n, big.get(k) ?? 0)` |
| 49 | 存活 | ArithmeticOperator | `(2 * hit) / (x.n + y.n)` → `2 * hit * (x.n + y.n)` |
| 49 | 存活 | ArithmeticOperator | `2 * hit` → `2 / hit` |
| 49 | 存活 | ArithmeticOperator | `x.n + y.n` → `x.n - y.n` |
| 54 | 存活 | Regex | `/\r?\n$/` → `/\r\n$/` |
| 54 | 存活 | Regex | `/\r?\n$/` → `/\r?\n/` |
| 55 | 存活 | MethodExpression | `bare(line).trim()` → `bare(line)` |
| 56 | 存活 | StringLiteral | `"open"` → `""` |
| 56 | 存活 | ConditionalExpression | `fenceScanner()(line) === "open"` → `true` |
| 56 | 存活 | ConditionalExpression | `fenceScanner()(line) === "open"` → `false` |
| 56 | 存活 | EqualityOperator | `fenceScanner()(line) === "open"` → `fenceScanner()(line) !== "open"` |
| 59 | 存活 | StringLiteral | `"block"` → `""` |
| 64 | 存活 | ConditionalExpression | `i < lines.length` → `true` |
| 64 | 存活 | EqualityOperator | `i < lines.length` → `i <= lines.length` |
| 64 | 存活 | EqualityOperator | `i < lines.length` → `i >= lines.length` |
| 64 | 存活 | ConditionalExpression | `i < lines.length && blank(lines[i]!)` → `false` |
| 64 | 無涵蓋 | UpdateOperator | `i++` → `i--` |
| 64 | 無涵蓋 | AssignmentOperator | `lead += lines[i++]` → `lead -= lines[i++]` |
| 65 | 存活 | BooleanLiteral | `!HEADING.test(bare(lines[k]!))` → `HEADING.test(bare(lines[k]!))` |
| 65 | 存活 | ConditionalExpression | `!blank(lines[k]!) && !LIST.test(bare(lines[k]!)) && !HEADING.test(bare(lines[k]!)) && !opensFence(bare(lines[k]!))` → `false` |
| 65 | 存活 | BooleanLiteral | `!opensFence(bare(lines[k]!))` → `opensFence(bare(lines[k]!))` |
| 65 | 存活 | ArrowFunction | `(k: number) => !blank(lines[k]!) && !LIST.test(bare(lines[k]!)) && !HEADING.test(bare(lines[k]!)) && !opensFence(bare(li…` → `() => undefined` |
| 69 | 存活 | StringLiteral | `"para"` → `""` |
| 71 | 無涵蓋 | StringLiteral | `"heading"` → `""` |
| 71 | 存活 | StringLiteral | `"line"` → `""` |
| 71 | 無涵蓋 | StringLiteral | `"list"` → `""` |
| 71 | 無涵蓋 | StringLiteral | `"para"` → `""` |
| 71 | 存活 | ConditionalExpression | `mode === "line"` → `true` |
| 71 | 存活 | ConditionalExpression | `mode === "line"` → `false` |
| 71 | 存活 | EqualityOperator | `mode === "line"` → `mode !== "line"` |
| 72 | 存活 | StringLiteral | `"open"` → `""` |
| 72 | 存活 | ConditionalExpression | `scan(first) === "open"` → `false` |
| 72 | 無涵蓋 | BlockStatement | `{ kind = "code"; while (end < lines.length && scan(bare(lines[end]!)) !== "close") end++; if (end < lines.length) end++;…` → `{}` |
| 73 | 無涵蓋 | StringLiteral | `"code"` → `""` |
| 74 | 無涵蓋 | StringLiteral | `"close"` → `""` |
| 74 | 無涵蓋 | ConditionalExpression | `end < lines.length` → `true` |
| 74 | 無涵蓋 | EqualityOperator | `end < lines.length` → `end <= lines.length` |
| 74 | 無涵蓋 | EqualityOperator | `end < lines.length` → `end >= lines.length` |
| 74 | 無涵蓋 | ConditionalExpression | `end < lines.length && scan(bare(lines[end]!)) !== "close"` → `false` |
| 74 | 無涵蓋 | LogicalOperator | `end < lines.length && scan(bare(lines[end]!)) !== "close"` → `end < lines.length \|\| scan(bare(lines[end]!)) !== "close"` |
| 74 | 無涵蓋 | UpdateOperator | `end++` → `end--` |
| 74 | 無涵蓋 | ConditionalExpression | `scan(bare(lines[end]!)) !== "close"` → `true` |
| 74 | 無涵蓋 | EqualityOperator | `scan(bare(lines[end]!)) !== "close"` → `scan(bare(lines[end]!)) === "close"` |
| 75 | 無涵蓋 | ConditionalExpression | `end < lines.length` → `true` |
| 75 | 無涵蓋 | ConditionalExpression | `end < lines.length` → `false` |
| 75 | 無涵蓋 | EqualityOperator | `end < lines.length` → `end <= lines.length` |
| 75 | 無涵蓋 | EqualityOperator | `end < lines.length` → `end >= lines.length` |
| 75 | 無涵蓋 | UpdateOperator | `end++` → `end--` |
| 76 | 無涵蓋 | StringLiteral | `"heading"` → `""` |
| 76 | 存活 | ConditionalExpression | `HEADING.test(first)` → `true` |
| 76 | 存活 | ConditionalExpression | `HEADING.test(first)` → `false` |
| 77 | 存活 | ConditionalExpression | `LIST.test(first)` → `true` |
| 78 | 存活 | StringLiteral | `"list"` → `""` |
| 79 | 存活 | ConditionalExpression | `end < lines.length && continues(end)` → `false` |
| 79 | 無涵蓋 | UpdateOperator | `end++` → `end--` |
| 80 | 存活 | StringLiteral | `">"` → `""` |
| 80 | 存活 | MethodExpression | `first.trimStart()` → `first.trimEnd()` |
| 80 | 存活 | ConditionalExpression | `first.trimStart().startsWith(">")` → `true` |
| 80 | 存活 | ConditionalExpression | `first.trimStart().startsWith(">")` → `false` |
| 80 | 存活 | MethodExpression | `first.trimStart().startsWith(">")` → `first.trimStart().endsWith(">")` |
| 80 | 無涵蓋 | BlockStatement | `{ kind = "quote"; while (end < lines.length && bare(lines[end]!).trimStart().startsWith(">")) end++; }` → `{}` |
| 81 | 無涵蓋 | StringLiteral | `"quote"` → `""` |
| 82 | 無涵蓋 | StringLiteral | `">"` → `""` |
| 82 | 無涵蓋 | MethodExpression | `bare(lines[end]!).trimStart()` → `bare(lines[end]!).trimEnd()` |
| 82 | 無涵蓋 | MethodExpression | `bare(lines[end]!).trimStart().startsWith(">")` → `bare(lines[end]!).trimStart().endsWith(">")` |
| 82 | 無涵蓋 | ConditionalExpression | `end < lines.length` → `true` |
| 82 | 無涵蓋 | EqualityOperator | `end < lines.length` → `end <= lines.length` |
| 82 | 無涵蓋 | EqualityOperator | `end < lines.length` → `end >= lines.length` |
| 82 | 無涵蓋 | ConditionalExpression | `end < lines.length && bare(lines[end]!).trimStart().startsWith(">")` → `false` |
| 82 | 無涵蓋 | LogicalOperator | `end < lines.length && bare(lines[end]!).trimStart().startsWith(">")` → `end < lines.length \|\| bare(lines[end]!).trimStart().startsWith(">")` |
| 82 | 無涵蓋 | UpdateOperator | `end++` → `end--` |
| 83 | 存活 | StringLiteral | `"\|"` → `""` |
| 83 | 存活 | MethodExpression | `first.trimStart()` → `first.trimEnd()` |
| 83 | 存活 | ConditionalExpression | `first.trimStart().startsWith("\|")` → `true` |
| 83 | 存活 | ConditionalExpression | `first.trimStart().startsWith("\|")` → `false` |
| 83 | 存活 | MethodExpression | `first.trimStart().startsWith("\|")` → `first.trimStart().endsWith("\|")` |
| 83 | 無涵蓋 | BlockStatement | `{ kind = "table"; while (end < lines.length && bare(lines[end]!).trimStart().startsWith("\|")) end++; }` → `{}` |
| 84 | 無涵蓋 | StringLiteral | `"table"` → `""` |
| 85 | 無涵蓋 | StringLiteral | `"\|"` → `""` |
| 85 | 無涵蓋 | MethodExpression | `bare(lines[end]!).trimStart()` → `bare(lines[end]!).trimEnd()` |
| 85 | 無涵蓋 | MethodExpression | `bare(lines[end]!).trimStart().startsWith("\|")` → `bare(lines[end]!).trimStart().endsWith("\|")` |
| 85 | 無涵蓋 | ConditionalExpression | `end < lines.length` → `true` |
| 85 | 無涵蓋 | EqualityOperator | `end < lines.length` → `end <= lines.length` |
| 85 | 無涵蓋 | EqualityOperator | `end < lines.length` → `end >= lines.length` |
| 85 | 無涵蓋 | ConditionalExpression | `end < lines.length && bare(lines[end]!).trimStart().startsWith("\|")` → `false` |
| 85 | 無涵蓋 | LogicalOperator | `end < lines.length && bare(lines[end]!).trimStart().startsWith("\|")` → `end < lines.length \|\| bare(lines[end]!).trimStart().startsWith("\|")` |
| 85 | 無涵蓋 | UpdateOperator | `end++` → `end--` |
| 86 | 存活 | BlockStatement | `{ while (end < lines.length && continues(end)) end++; }` → `{}` |
| 87 | 存活 | ConditionalExpression | `end < lines.length && continues(end)` → `false` |
| 89 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 90 | 存活 | Regex | `/(\r?\n)$/` → `/(\r?\n)/` |
| 91 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 94 | 存活 | AssignmentOperator | `gap += lines[j++]` → `gap -= lines[j++]` |
| 95 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 126 | 存活 | ConditionalExpression | `ids.size > 0xffff` → `false` |
| 126 | 存活 | EqualityOperator | `ids.size > 0xffff` → `ids.size >= 0xffff` |
| 135 | 存活 | ArithmeticOperator | `i + k` → `i - k` |
| 135 | 存活 | ArithmeticOperator | `j + k` → `j - k` |
| 139 | 存活 | ConditionalExpression | `fromBase[x]! < 0` → `true` |
| 139 | 存活 | EqualityOperator | `fromBase[x]! < 0` → `fromBase[x]! <= 0` |
| 139 | 存活 | ConditionalExpression | `l` → `false` |
| 139 | 無涵蓋 | CallExpression | `l.push(x);` → `;` |
| 139 | 存活 | EqualityOperator | `x < base.length` → `x <= base.length` |
| 141 | 存活 | ConditionalExpression | `toBase[y]! >= 0` → `false` |
| 141 | 存活 | EqualityOperator | `toBase[y]! >= 0` → `toBase[y]! > 0` |
| 143 | 存活 | ConditionalExpression | `l.length > 0` → `true` |
| 143 | 存活 | EqualityOperator | `l.length > 0` → `l.length >= 0` |
| 143 | 存活 | CallExpression | `link(y, l.shift()!);` → `;` |
| 145 | 存活 | ConditionalExpression | `exactOnly` → `false` |
| 148 | 存活 | EqualityOperator | `k <= anchorsI.length` → `k < anchorsI.length` |
| 149 | 存活 | ConditionalExpression | `k < anchorsI.length` → `true` |
| 149 | 存活 | EqualityOperator | `k < anchorsI.length` → `k <= anchorsI.length` |
| 150 | 存活 | ConditionalExpression | `k < anchorsJ.length` → `true` |
| 150 | 存活 | EqualityOperator | `k < anchorsJ.length` → `k <= anchorsJ.length` |
| 152 | 存活 | ConditionalExpression | `fromBase[x]! < 0` → `true` |
| 152 | 存活 | EqualityOperator | `fromBase[x]! < 0` → `fromBase[x]! <= 0` |
| 152 | 存活 | EqualityOperator | `x < ei` → `x <= ei` |
| 153 | 存活 | ConditionalExpression | `toBase[y]! < 0` → `true` |
| 153 | 存活 | EqualityOperator | `toBase[y]! < 0` → `toBase[y]! <= 0` |
| 153 | 存活 | EqualityOperator | `y < ej` → `y <= ej` |
| 154 | 存活 | ArithmeticOperator | `ei + 1` → `ei - 1` |
| 154 | 存活 | ArithmeticOperator | `ej + 1` → `ej - 1` |
| 155 | 存活 | ConditionalExpression | `bs.length === 0` → `false` |
| 155 | 存活 | ConditionalExpression | `bs.length === 0 \|\| ss.length === 0` → `false` |
| 155 | 存活 | LogicalOperator | `bs.length === 0 \|\| ss.length === 0` → `bs.length === 0 && ss.length === 0` |
| 155 | 存活 | ConditionalExpression | `ss.length === 0` → `false` |
| 156 | 存活 | UnaryOperator | `-1` → `+1` |
| 157 | 存活 | BlockStatement | `{ let best = -1, bestScore = KEEP_MOVED; for (let q = last + 1; q < bs.length; q++) { const x = bs[q]!; if (fromBase[x]!…` → `{}` |
| 159 | 存活 | ConditionalExpression | `q < bs.length` → `false` |
| 159 | 存活 | EqualityOperator | `q < bs.length` → `q >= bs.length` |
| 159 | 存活 | BlockStatement | `{ const x = bs[q]!; if (fromBase[x]! >= 0) continue; const score = dice(base[x]!, side[y]!); if (score >= bestScore) { b…` → `{}` |
| 161 | 存活 | ConditionalExpression | `fromBase[x]! >= 0` → `true` |
| 161 | 存活 | ConditionalExpression | `fromBase[x]! >= 0` → `false` |
| 161 | 存活 | EqualityOperator | `fromBase[x]! >= 0` → `fromBase[x]! > 0` |
| 161 | 存活 | EqualityOperator | `fromBase[x]! >= 0` → `fromBase[x]! < 0` |
| 163 | 存活 | ConditionalExpression | `score >= bestScore` → `true` |
| 163 | 存活 | ConditionalExpression | `score >= bestScore` → `false` |
| 163 | 存活 | EqualityOperator | `score >= bestScore` → `score > bestScore` |
| 163 | 存活 | EqualityOperator | `score >= bestScore` → `score < bestScore` |
| 163 | 存活 | BlockStatement | `{ bestScore = score; best = q; }` → `{}` |
| 165 | 存活 | ConditionalExpression | `best >= 0` → `false` |
| 165 | 存活 | EqualityOperator | `best >= 0` → `best > 0` |
| 165 | 存活 | CallExpression | `link(y, bs[best]!);` → `;` |
| 165 | 存活 | BlockStatement | `{ link(y, bs[best]!); last = best; }` → `{}` |
| 169 | 存活 | MethodExpression | `bs.filter((x) => fromBase[x]! < 0)` → `bs` |
| 169 | 存活 | ConditionalExpression | `fromBase[x]! < 0` → `true` |
| 169 | 存活 | EqualityOperator | `fromBase[x]! < 0` → `fromBase[x]! <= 0` |
| 169 | 存活 | MethodExpression | `ss.filter((y) => toBase[y]! < 0)` → `ss` |
| 169 | 存活 | ConditionalExpression | `toBase[y]! < 0` → `true` |
| 169 | 存活 | EqualityOperator | `toBase[y]! < 0` → `toBase[y]! <= 0` |
| 170 | 存活 | ConditionalExpression | `restB.length === 1` → `true` |
| 170 | 存活 | ConditionalExpression | `restB.length === 1 && restS.length === 1` → `true` |
| 170 | 存活 | LogicalOperator | `restB.length === 1 && restS.length === 1` → `restB.length === 1 \|\| restS.length === 1` |
| 170 | 存活 | ConditionalExpression | `restS.length === 1` → `true` |
| 173 | 存活 | CallExpression | `freeB.push(x);` → `;` |
| 173 | 存活 | ConditionalExpression | `fromBase[x]! < 0` → `true` |
| 173 | 存活 | ConditionalExpression | `fromBase[x]! < 0` → `false` |
| 173 | 存活 | EqualityOperator | `fromBase[x]! < 0` → `fromBase[x]! <= 0` |
| 173 | 存活 | EqualityOperator | `fromBase[x]! < 0` → `fromBase[x]! >= 0` |
| 173 | 存活 | EqualityOperator | `x < base.length` → `x <= base.length` |
| 173 | 存活 | ConditionalExpression | `x < base.length` → `false` |
| 173 | 存活 | EqualityOperator | `x < base.length` → `x >= base.length` |
| 174 | 存活 | CallExpression | `freeS.push(y);` → `;` |
| 174 | 存活 | ConditionalExpression | `toBase[y]! < 0` → `true` |
| 174 | 存活 | EqualityOperator | `toBase[y]! < 0` → `toBase[y]! <= 0` |
| 174 | 存活 | ConditionalExpression | `toBase[y]! < 0` → `false` |
| 174 | 存活 | EqualityOperator | `toBase[y]! < 0` → `toBase[y]! >= 0` |
| 174 | 存活 | ConditionalExpression | `y < side.length` → `false` |
| 174 | 存活 | EqualityOperator | `y < side.length` → `y <= side.length` |
| 174 | 存活 | EqualityOperator | `y < side.length` → `y >= side.length` |
| 175 | 存活 | ArithmeticOperator | `freeB.length * freeS.length` → `freeB.length / freeS.length` |
| 175 | 存活 | ConditionalExpression | `freeB.length * freeS.length <= MAX_FUZZY_PAIRS` → `false` |
| 175 | 存活 | ConditionalExpression | `freeB.length * freeS.length <= MAX_FUZZY_PAIRS` → `true` |
| 175 | 存活 | EqualityOperator | `freeB.length * freeS.length <= MAX_FUZZY_PAIRS` → `freeB.length * freeS.length < MAX_FUZZY_PAIRS` |
| 175 | 存活 | EqualityOperator | `freeB.length * freeS.length <= MAX_FUZZY_PAIRS` → `freeB.length * freeS.length > MAX_FUZZY_PAIRS` |
| 175 | 存活 | BlockStatement | `{ for (const y of freeS) { let best = -1, bestScore = 0, second = 0; for (const x of freeB) { if (fromBase[x]! >= 0) con…` → `{}` |
| 176 | 存活 | BlockStatement | `{ let best = -1, bestScore = 0, second = 0; for (const x of freeB) { if (fromBase[x]! >= 0) continue; const score = dice…` → `{}` |
| 177 | 存活 | UnaryOperator | `-1` → `+1` |
| 178 | 存活 | BlockStatement | `{ if (fromBase[x]! >= 0) continue; const score = dice(base[x]!, side[y]!); if (score > bestScore) { second = bestScore; …` → `{}` |
| 179 | 存活 | ConditionalExpression | `fromBase[x]! >= 0` → `false` |
| 179 | 存活 | ConditionalExpression | `fromBase[x]! >= 0` → `true` |
| 179 | 存活 | EqualityOperator | `fromBase[x]! >= 0` → `fromBase[x]! > 0` |
| 179 | 存活 | EqualityOperator | `fromBase[x]! >= 0` → `fromBase[x]! < 0` |
| 181 | 存活 | ConditionalExpression | `score > bestScore` → `false` |
| 181 | 存活 | ConditionalExpression | `score > bestScore` → `true` |
| 181 | 存活 | EqualityOperator | `score > bestScore` → `score >= bestScore` |
| 181 | 存活 | EqualityOperator | `score > bestScore` → `score <= bestScore` |
| 181 | 無涵蓋 | ConditionalExpression | `score > second` → `true` |
| 181 | 無涵蓋 | ConditionalExpression | `score > second` → `false` |
| 181 | 無涵蓋 | EqualityOperator | `score > second` → `score >= second` |
| 181 | 無涵蓋 | EqualityOperator | `score > second` → `score <= second` |
| 181 | 存活 | BlockStatement | `{ second = bestScore; bestScore = score; best = x; }` → `{}` |
| 183 | 存活 | ConditionalExpression | `best >= 0` → `true` |
| 183 | 存活 | EqualityOperator | `best >= 0` → `best > 0` |
| 183 | 存活 | EqualityOperator | `best >= 0` → `best < 0` |
| 183 | 存活 | ConditionalExpression | `best >= 0 && bestScore >= FIND_VALID` → `true` |
| 183 | 存活 | LogicalOperator | `best >= 0 && bestScore >= FIND_VALID` → `best >= 0 \|\| bestScore >= FIND_VALID` |
| 183 | 存活 | ConditionalExpression | `best >= 0 && bestScore >= FIND_VALID && second < FIND_VALID` → `true` |
| 183 | 存活 | ConditionalExpression | `best >= 0 && bestScore >= FIND_VALID && second < FIND_VALID` → `false` |
| 183 | 存活 | LogicalOperator | `best >= 0 && bestScore >= FIND_VALID && second < FIND_VALID` → `best >= 0 && bestScore >= FIND_VALID \|\| second < FIND_VALID` |
| 183 | 存活 | ConditionalExpression | `bestScore >= FIND_VALID` → `true` |
| 183 | 存活 | EqualityOperator | `bestScore >= FIND_VALID` → `bestScore > FIND_VALID` |
| 183 | 存活 | EqualityOperator | `bestScore >= FIND_VALID` → `bestScore < FIND_VALID` |
| 183 | 無涵蓋 | CallExpression | `link(y, best);` → `;` |
| 183 | 無涵蓋 | CallExpression | `moved.add(y);` → `;` |
| 183 | 無涵蓋 | ConditionalExpression | `second < FIND_VALID` → `true` |
| 183 | 無涵蓋 | EqualityOperator | `second < FIND_VALID` → `second <= FIND_VALID` |
| 183 | 無涵蓋 | EqualityOperator | `second < FIND_VALID` → `second >= FIND_VALID` |
| 183 | 無涵蓋 | BlockStatement | `{ link(y, best); moved.add(y); }` → `{}` |
| 206 | 存活 | StringLiteral | `"block"` → `""` |
| 209 | 存活 | ConditionalExpression | `!mm \|\| !tm` → `false` |
| 209 | 存活 | LogicalOperator | `!mm \|\| !tm` → `!mm && !tm` |
| 213 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 213 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 213 | 存活 | ObjectLiteral | `{ base: b, incoming: inc, current: cur, before: "", after: "" }` → `{}` |
| 214 | 存活 | CallExpression | `kinds.push(kind);` → `;` |
| 218 | 存活 | UpdateOperator | `nextId++` → `nextId--` |
| 219 | 存活 | StringLiteral | `"base"` → `""` |
| 220 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 220 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 220 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 220 | 存活 | StringLiteral | `"base"` → `""` |
| 220 | 存活 | StringLiteral | `"para"` → `""` |
| 220 | 存活 | UnaryOperator | `-1` → `+1` |
| 220 | 存活 | ObjectLiteral | `{ text: "", gap: "", kind: "para", key: "" }` → `{}` |
| 222 | 存活 | UnaryOperator | `-1` → `+1` |
| 223 | 存活 | StringLiteral | `"mine"` → `""` |
| 223 | 存活 | StringLiteral | `"theirs"` → `""` |
| 227 | 存活 | ArrowFunction | `(u: Unit \| undefined, i: number) => u !== undefined && u.key === B.units[i]!.key` → `() => undefined` |
| 227 | 存活 | ConditionalExpression | `u !== undefined` → `true` |
| 227 | 存活 | EqualityOperator | `u !== undefined` → `u === undefined` |
| 227 | 存活 | ConditionalExpression | `u !== undefined && u.key === B.units[i]!.key` → `false` |
| 229 | 存活 | ArrowFunction | `(d: Doc, j: number): string \| null => (j >= 0 && j < d.units.length - 1 ? d.units[j]!.gap : null)` → `() => undefined` |
| 229 | 存活 | ArithmeticOperator | `d.units.length - 1` → `d.units.length + 1` |
| 229 | 存活 | EqualityOperator | `j < d.units.length - 1` → `j <= d.units.length - 1` |
| 229 | 存活 | ConditionalExpression | `j < d.units.length - 1` → `true` |
| 229 | 存活 | EqualityOperator | `j < d.units.length - 1` → `j >= d.units.length - 1` |
| 229 | 存活 | EqualityOperator | `j >= 0` → `j > 0` |
| 229 | 存活 | ConditionalExpression | `j >= 0 && j < d.units.length - 1` → `false` |
| 230 | 存活 | BlockStatement | `{ const bg = B.units[i]!.gap; const mg = interiorGap(M, mj), tg = interiorGap(T, tj); if (i === B.units.length - 1) retu…` → `{}` |
| 233 | 存活 | ArithmeticOperator | `B.units.length - 1` → `B.units.length + 1` |
| 233 | 存活 | ConditionalExpression | `i === B.units.length - 1` → `true` |
| 233 | 存活 | ConditionalExpression | `i === B.units.length - 1` → `false` |
| 233 | 存活 | EqualityOperator | `i === B.units.length - 1` → `i !== B.units.length - 1` |
| 233 | 存活 | LogicalOperator | `mg ?? tg` → `mg && tg` |
| 233 | 存活 | LogicalOperator | `mg ?? tg ?? bg` → `(mg ?? tg) && bg` |
| 234 | 存活 | ConditionalExpression | `mg !== bg` → `true` |
| 234 | 存活 | EqualityOperator | `mg !== bg` → `mg === bg` |
| 234 | 存活 | ConditionalExpression | `mg !== null` → `true` |
| 234 | 存活 | EqualityOperator | `mg !== null` → `mg === null` |
| 234 | 存活 | ConditionalExpression | `mg !== null && mg !== bg` → `true` |
| 234 | 存活 | ConditionalExpression | `mg !== null && mg !== bg` → `false` |
| 234 | 存活 | LogicalOperator | `mg !== null && mg !== bg` → `mg !== null \|\| mg !== bg` |
| 235 | 存活 | ConditionalExpression | `tg !== bg` → `true` |
| 235 | 存活 | EqualityOperator | `tg !== bg` → `tg === bg` |
| 235 | 存活 | ConditionalExpression | `tg !== null` → `true` |
| 235 | 存活 | EqualityOperator | `tg !== null` → `tg === null` |
| 235 | 存活 | ConditionalExpression | `tg !== null && tg !== bg` → `true` |
| 235 | 存活 | ConditionalExpression | `tg !== null && tg !== bg` → `false` |
| 235 | 存活 | LogicalOperator | `tg !== null && tg !== bg` → `tg !== null \|\| tg !== bg` |
| 241 | 存活 | ConditionalExpression | `mj >= 0` → `true` |
| 241 | 存活 | ConditionalExpression | `tj >= 0` → `true` |
| 242 | 存活 | ConditionalExpression | `mj >= 0` → `true` |
| 242 | 存活 | ConditionalExpression | `tj >= 0` → `true` |
| 243 | 存活 | ConditionalExpression | `mu !== undefined` → `true` |
| 243 | 存活 | ConditionalExpression | `tu !== undefined` → `true` |
| 246 | 存活 | ConditionalExpression | `mj < 0 && tj < 0` → `false` |
| 246 | 存活 | LogicalOperator | `mj < 0 && tj < 0` → `mj < 0 \|\| tj < 0` |
| 246 | 無涵蓋 | BooleanLiteral | `true` → `false` |
| 246 | 無涵蓋 | BlockStatement | `{ n.deleted = true; continue; }` → `{}` |
| 247 | 存活 | ConditionalExpression | `mj < 0 \|\| tj < 0` → `false` |
| 247 | 存活 | LogicalOperator | `mj < 0 \|\| tj < 0` → `mj < 0 && tj < 0` |
| 247 | 存活 | BlockStatement | `{ // One side removed it: gone if the other left it alone, else a conflict that keeps incoming's choice. const touched =…` → `{}` |
| 249 | 存活 | EqualityOperator | `mj < 0` → `mj >= 0` |
| 250 | 存活 | BooleanLiteral | `!touched` → `touched` |
| 250 | 存活 | ConditionalExpression | `!touched` → `true` |
| 250 | 存活 | ConditionalExpression | `!touched` → `false` |
| 250 | 存活 | BlockStatement | `{ n.deleted = true; continue; }` → `{}` |
| 252 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 252 | 無涵蓋 | StringLiteral | `"edit-delete"` → `""` |
| 252 | 存活 | StringLiteral | `"move-delete"` → `""` |
| 255 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 255 | 無涵蓋 | StringLiteral | `"edit-delete"` → `""` |
| 255 | 存活 | StringLiteral | `"move-delete"` → `""` |
| 256 | 存活 | ObjectLiteral | `{ text: mu!.text, gap }` → `{}` |
| 260 | 存活 | ConditionalExpression | `editedM && editedT` → `true` |
| 260 | 存活 | LogicalOperator | `editedM && editedT` → `editedM \|\| editedT` |
| 260 | 存活 | ConditionalExpression | `editedM && editedT && mu!.key !== tu!.key` → `true` |
| 260 | 存活 | ConditionalExpression | `editedM && editedT && mu!.key !== tu!.key` → `false` |
| 260 | 存活 | LogicalOperator | `editedM && editedT && mu!.key !== tu!.key` → `editedM && editedT \|\| mu!.key !== tu!.key` |
| 260 | 無涵蓋 | ConditionalExpression | `mu!.key !== tu!.key` → `true` |
| 260 | 無涵蓋 | EqualityOperator | `mu!.key !== tu!.key` → `mu!.key === tu!.key` |
| 260 | 無涵蓋 | BlockStatement | `{ const r = threeWayMergeBody(baseText, mu!.text, tu!.text); if (r.clean) content.set(n, { text: r.merged, gap }); else …` → `{}` |
| 262 | 無涵蓋 | ConditionalExpression | `r.clean` → `true` |
| 262 | 無涵蓋 | ConditionalExpression | `r.clean` → `false` |
| 262 | 無涵蓋 | ObjectLiteral | `{ text: r.merged, gap }` → `{}` |
| 263 | 無涵蓋 | StringLiteral | `"edit-edit"` → `""` |
| 263 | 無涵蓋 | BlockStatement | `{ addConflict("edit-edit", baseText, mu!.text, tu!.text); content.set(n, { text: mu!.text, gap }); }` → `{}` |
| 263 | 無涵蓋 | ObjectLiteral | `{ text: mu!.text, gap }` → `{}` |
| 271 | 存活 | CallExpression | `at.attached.push(n);` → `;` |
| 271 | 存活 | ConditionalExpression | `n.baseIndex < 0` → `false` |
| 271 | 存活 | BlockStatement | `{ at.attached.push(n); return; }` → `{}` |
| 272 | 存活 | ConditionalExpression | `n.deleted` → `false` |
| 274 | 存活 | ConditionalExpression | `before !== undefined` → `false` |
| 274 | 存活 | BlockStatement | `{ if (before !== at) moveMove = true; // the same unit moved to different places return; }` → `{}` |
| 275 | 存活 | ConditionalExpression | `before !== at` → `false` |
| 275 | 存活 | BooleanLiteral | `true` → `false` |
| 282 | 存活 | ConditionalExpression | `n.baseIndex < 0` → `false` |
| 286 | 存活 | StringLiteral | `"move-move"` → `""` |
| 286 | 存活 | ConditionalExpression | `moveMove` → `false` |
| 286 | 存活 | ObjectLiteral | `{ order: "move-move", kinds }` → `{}` |
| 291 | 存活 | ArrowFunction | `(n: Node) => n.unit.key` → `() => undefined` |
| 292 | 存活 | ArrowFunction | `(x, y) => (sortKey(x) < sortKey(y) ? -1 : sortKey(x) > sortKey(y) ? 1 : x.id - y.id)` → `() => undefined` |
| 292 | 存活 | UnaryOperator | `-1` → `+1` |
| 292 | 存活 | MethodExpression | `[...xs].sort((x, y) => (sortKey(x) < sortKey(y) ? -1 : sortKey(x) > sortKey(y) ? 1 : x.id - y.id))` → `[...xs]` |
| 292 | 存活 | ConditionalExpression | `sortKey(x) < sortKey(y)` → `true` |
| 292 | 存活 | EqualityOperator | `sortKey(x) < sortKey(y)` → `sortKey(x) <= sortKey(y)` |
| 292 | 存活 | ConditionalExpression | `sortKey(x) < sortKey(y)` → `false` |
| 292 | 存活 | EqualityOperator | `sortKey(x) < sortKey(y)` → `sortKey(x) >= sortKey(y)` |
| 292 | 存活 | ConditionalExpression | `sortKey(x) > sortKey(y)` → `true` |
| 292 | 存活 | ConditionalExpression | `sortKey(x) > sortKey(y)` → `false` |
| 292 | 存活 | EqualityOperator | `sortKey(x) > sortKey(y)` → `sortKey(x) >= sortKey(y)` |
| 292 | 存活 | EqualityOperator | `sortKey(x) > sortKey(y)` → `sortKey(x) <= sortKey(y)` |
| 292 | 無涵蓋 | ArithmeticOperator | `x.id - y.id` → `x.id + y.id` |
| 294 | 存活 | BlockStatement | `{ const chain: Node[] = []; for (let x: Node = c; ; ) { chain.push(x); if (x.attached.length === 0) return chain; const …` → `{}` |
| 296 | 存活 | ConditionalExpression | `for (let x: Node = c; ; ) { chain.push(x); if (x.attached.length === 0) return chain; const next = x.attached[0]!; if (x…` → `for (let x: Node = c; false;) { chain.push(x); if (x.attached.length === 0) return chain; const next = x.attached[0]!; if (x.attached.length !== 1 \|\| next.baseIndex >= 0 \|\| next.origin !== c.origin) return null; x = next; }` |
| 298 | 存活 | ConditionalExpression | `x.attached.length === 0` → `true` |
| 298 | 存活 | ConditionalExpression | `x.attached.length === 0` → `false` |
| 298 | 存活 | EqualityOperator | `x.attached.length === 0` → `x.attached.length !== 0` |
| 300 | 存活 | ConditionalExpression | `next.baseIndex >= 0` → `false` |
| 300 | 存活 | EqualityOperator | `next.baseIndex >= 0` → `next.baseIndex > 0` |
| 300 | 存活 | EqualityOperator | `next.baseIndex >= 0` → `next.baseIndex < 0` |
| 300 | 存活 | ConditionalExpression | `next.origin !== c.origin` → `false` |
| 300 | 存活 | EqualityOperator | `next.origin !== c.origin` → `next.origin === c.origin` |
| 300 | 存活 | ConditionalExpression | `x.attached.length !== 1` → `false` |
| 300 | 存活 | EqualityOperator | `x.attached.length !== 1` → `x.attached.length === 1` |
| 300 | 存活 | ConditionalExpression | `x.attached.length !== 1 \|\| next.baseIndex >= 0` → `false` |
| 300 | 存活 | LogicalOperator | `x.attached.length !== 1 \|\| next.baseIndex >= 0` → `x.attached.length !== 1 && next.baseIndex >= 0` |
| 300 | 存活 | ConditionalExpression | `x.attached.length !== 1 \|\| next.baseIndex >= 0 \|\| next.origin !== c.origin` → `true` |
| 300 | 存活 | ConditionalExpression | `x.attached.length !== 1 \|\| next.baseIndex >= 0 \|\| next.origin !== c.origin` → `false` |
| 300 | 存活 | LogicalOperator | `x.attached.length !== 1 \|\| next.baseIndex >= 0 \|\| next.origin !== c.origin` → `(x.attached.length !== 1 \|\| next.baseIndex >= 0) && next.origin !== c.origin` |
| 305 | 存活 | ConditionalExpression | `depth > 100_000` → `false` |
| 305 | 存活 | EqualityOperator | `depth > 100_000` → `depth >= 100_000` |
| 305 | 存活 | ConditionalExpression | `depth > 100_000 \|\| emitted.has(n)` → `false` |
| 305 | 存活 | LogicalOperator | `depth > 100_000 \|\| emitted.has(n)` → `depth > 100_000 && emitted.has(n)` |
| 309 | 存活 | EqualityOperator | `n.baseIndex >= 0` → `n.baseIndex > 0` |
| 310 | 存活 | ObjectLiteral | `{ text: n.unit.text, gap: n.unit.gap, kind: n.unit.kind, node: n }` → `{}` |
| 317 | 存活 | ConditionalExpression | `c.baseIndex < 0` → `true` |
| 317 | 存活 | ConditionalExpression | `c.baseIndex < 0` → `false` |
| 317 | 存活 | EqualityOperator | `c.baseIndex < 0` → `c.baseIndex <= 0` |
| 317 | 存活 | EqualityOperator | `c.baseIndex < 0` → `c.baseIndex >= 0` |
| 318 | 存活 | StringLiteral | `"mine"` → `""` |
| 318 | 存活 | StringLiteral | `"theirs"` → `""` |
| 318 | 存活 | ConditionalExpression | `c.origin === "mine"` → `false` |
| 318 | 存活 | EqualityOperator | `c.origin === "mine"` → `c.origin !== "mine"` |
| 318 | 存活 | ConditionalExpression | `c.origin === "mine" \|\| c.origin === "theirs"` → `true` |
| 318 | 存活 | LogicalOperator | `c.origin === "mine" \|\| c.origin === "theirs"` → `c.origin === "mine" && c.origin === "theirs"` |
| 318 | 存活 | EqualityOperator | `c.origin === "theirs"` → `c.origin !== "theirs"` |
| 318 | 存活 | ConditionalExpression | `c.origin === "theirs"` → `false` |
| 318 | 存活 | ConditionalExpression | `chain && (c.origin === "mine" \|\| c.origin === "theirs")` → `false` |
| 318 | 存活 | CallExpression | `chains[c.origin].push(chain);` → `;` |
| 320 | 存活 | ConditionalExpression | `chains.mine.length === 1 && chains.theirs.length === 1` → `false` |
| 320 | 無涵蓋 | BlockStatement | `{ const text = (ch: Node[]) => { const t = ch.map((x) => x.unit.text + x.unit.gap).join(""); return t.endsWith("\n") ? t…` → `{}` |
| 321 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 321 | 無涵蓋 | StringLiteral | `"\n"` → `""` |
| 321 | 無涵蓋 | ArrowFunction | `(x) => x.unit.text + x.unit.gap` → `() => undefined` |
| 321 | 無涵蓋 | StringLiteral | `'${t}\n'` → `''` |
| 321 | 無涵蓋 | MethodExpression | `t.endsWith("\n")` → `t.startsWith("\n")` |
| 321 | 無涵蓋 | ArithmeticOperator | `x.unit.text + x.unit.gap` → `x.unit.text - x.unit.gap` |
| 321 | 無涵蓋 | BlockStatement | `{ const t = ch.map((x) => x.unit.text + x.unit.gap).join(""); return t.endsWith("\n") ? t : '${t}\n'; }` → `{}` |
| 322 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 322 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 322 | 無涵蓋 | Regex | `/(\r?\n)+$/` → `/(\r?\n)+/` |
| 322 | 無涵蓋 | Regex | `/(\r?\n)+$/` → `/(\r?\n)$/` |
| 322 | 無涵蓋 | Regex | `/(\r?\n)+$/` → `/(\r\n)+$/` |
| 323 | 無涵蓋 | ArrayDeclaration | `[...chains.mine[0]!, ...chains.theirs[0]!]` → `[]` |
| 323 | 無涵蓋 | CallExpression | `emitted.add(x);` → `;` |
| 325 | 無涵蓋 | StringLiteral | `"mine"` → `""` |
| 325 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 325 | 無涵蓋 | ObjectLiteral | `{ text: merged, gap: first.unit.gap, kind: first.unit.kind, key: merged }` → `{}` |
| 326 | 存活 | ArrayDeclaration | `[...chains.mine, ...chains.theirs]` → `[]` |
| 326 | 存活 | CallExpression | `kids.push(list[0]!);` → `;` |
| 327 | 存活 | ArithmeticOperator | `depth + 1` → `depth - 1` |
| 332 | 存活 | BooleanLiteral | `!n.deleted` → `n.deleted` |
| 332 | 無涵蓋 | StringLiteral | `"cycle"` → `""` |
| 332 | 存活 | ArrowFunction | `(n) => (n.baseIndex < 0 \|\| !n.deleted) && !emitted.has(n) && n !== head` → `() => undefined` |
| 332 | 存活 | ConditionalExpression | `(n.baseIndex < 0 \|\| !n.deleted) && !emitted.has(n) && n !== head` → `false` |
| 332 | 存活 | ArrayDeclaration | `[...baseNodes, ...mineNodes, ...theirNodes]` → `[]` |
| 332 | 存活 | ConditionalExpression | `[...baseNodes, ...mineNodes, ...theirNodes].some((n) => (n.baseIndex < 0 \|\| !n.deleted) && !emitted.has(n) && n !== head…` → `false` |
| 332 | 存活 | MethodExpression | `[...baseNodes, ...mineNodes, ...theirNodes].some((n) => (n.baseIndex < 0 \|\| !n.deleted) && !emitted.has(n) && n !== head…` → `[...baseNodes, ...mineNodes, ...theirNodes].every(n => (n.baseIndex < 0 \|\| !n.deleted) && !emitted.has(n) && n !== head)` |
| 332 | 無涵蓋 | ConditionalExpression | `n !== head` → `true` |
| 332 | 無涵蓋 | EqualityOperator | `n !== head` → `n === head` |
| 332 | 存活 | ConditionalExpression | `n.baseIndex < 0` → `false` |
| 332 | 存活 | EqualityOperator | `n.baseIndex < 0` → `n.baseIndex <= 0` |
| 332 | 存活 | EqualityOperator | `n.baseIndex < 0` → `n.baseIndex >= 0` |
| 332 | 存活 | ConditionalExpression | `n.baseIndex < 0 \|\| !n.deleted` → `true` |
| 332 | 存活 | LogicalOperator | `n.baseIndex < 0 \|\| !n.deleted` → `n.baseIndex < 0 && !n.deleted` |
| 332 | 無涵蓋 | ObjectLiteral | `{ order: "cycle", kinds }` → `{}` |
| 340 | 存活 | StringLiteral | `"mine"` → `""` |
| 340 | 存活 | StringLiteral | `"theirs"` → `""` |
| 343 | 存活 | ArrowFunction | `(n: Node) => n.baseIndex >= 0 && other.moved.has(other.fromBase[n.baseIndex]!)` → `() => undefined` |
| 343 | 存活 | ConditionalExpression | `n.baseIndex >= 0` → `true` |
| 343 | 存活 | EqualityOperator | `n.baseIndex >= 0` → `n.baseIndex > 0` |
| 343 | 存活 | EqualityOperator | `n.baseIndex >= 0` → `n.baseIndex < 0` |
| 343 | 存活 | ConditionalExpression | `n.baseIndex >= 0 && other.moved.has(other.fromBase[n.baseIndex]!)` → `false` |
| 344 | 存活 | ConditionalExpression | `n.baseIndex >= 0` → `true` |
| 344 | 存活 | ConditionalExpression | `n.baseIndex >= 0 && own.moved.has(y)` → `true` |
| 344 | 存活 | LogicalOperator | `n.baseIndex >= 0 && own.moved.has(y)` → `n.baseIndex >= 0 \|\| own.moved.has(y)` |
| 344 | 存活 | ConditionalExpression | `n.baseIndex >= 0 && own.moved.has(y) && merged.has(n)` → `true` |
| 344 | 存活 | LogicalOperator | `n.baseIndex >= 0 && own.moved.has(y) && merged.has(n)` → `n.baseIndex >= 0 && own.moved.has(y) \|\| merged.has(n)` |
| 344 | 存活 | LogicalOperator | `n.baseIndex >= 0 && own.moved.has(y) && merged.has(n) && !otherMoved(n)` → `n.baseIndex >= 0 && own.moved.has(y) && merged.has(n) \|\| !otherMoved(n)` |
| 347 | 存活 | ConditionalExpression | `v === u` → `false` |
| 347 | 存活 | ConditionalExpression | `v === u \|\| !merged.has(v)` → `false` |
| 347 | 存活 | LogicalOperator | `v === u \|\| !merged.has(v)` → `v === u && !merged.has(v)` |
| 347 | 存活 | ConditionalExpression | `v === u \|\| !merged.has(v) \|\| otherMoved(v)` → `false` |
| 347 | 存活 | LogicalOperator | `v === u \|\| !merged.has(v) \|\| otherMoved(v)` → `(v === u \|\| !merged.has(v)) && otherMoved(v)` |
| 347 | 存活 | ConditionalExpression | `v === u \|\| !merged.has(v) \|\| otherMoved(v) \|\| (v.baseIndex < 0 && v.origin !== sideName)` → `false` |
| 347 | 存活 | LogicalOperator | `v === u \|\| !merged.has(v) \|\| otherMoved(v) \|\| (v.baseIndex < 0 && v.origin !== sideName)` → `(v === u \|\| !merged.has(v) \|\| otherMoved(v)) && v.baseIndex < 0 && v.origin !== sideName` |
| 347 | 存活 | EqualityOperator | `v.baseIndex < 0` → `v.baseIndex <= 0` |
| 347 | 存活 | ConditionalExpression | `v.baseIndex < 0 && v.origin !== sideName` → `false` |
| 347 | 存活 | ConditionalExpression | `v.origin !== sideName` → `true` |
| 347 | 存活 | EqualityOperator | `v.origin !== sideName` → `v.origin === sideName` |
| 348 | 存活 | StringLiteral | `"move-move"` → `""` |
| 348 | 存活 | EqualityOperator | `merged.get(u)! < merged.get(v)!` → `merged.get(u)! <= merged.get(v)!` |
| 348 | 存活 | EqualityOperator | `ownPos.get(u)! < ownPos.get(v)!` → `ownPos.get(u)! <= ownPos.get(v)!` |
| 356 | 存活 | ConditionalExpression | `endGap(M) !== endGap(B)` → `true` |
| 356 | 存活 | ConditionalExpression | `endGap(M) !== endGap(B)` → `false` |
| 356 | 存活 | EqualityOperator | `endGap(M) !== endGap(B)` → `endGap(M) === endGap(B)` |
| 357 | 存活 | ConditionalExpression | `M.lead !== B.lead` → `true` |
| 357 | 存活 | ConditionalExpression | `M.lead !== B.lead` → `false` |
| 357 | 存活 | EqualityOperator | `M.lead !== B.lead` → `M.lead === B.lead` |
| 361 | 存活 | ArithmeticOperator | `k + 1` → `k - 1` |
| 364 | 存活 | BooleanLiteral | `!/\n/.test(gap)` → `/\n/.test(gap)` |
| 364 | 存活 | ConditionalExpression | `!/\n/.test(gap) \|\| (mode === "block" && u.kind === "para" && next?.kind === "para" && !/\n[ \t]*\r?\n/.test(gap))` → `true` |
| 364 | 存活 | ConditionalExpression | `!/\n/.test(gap) \|\| (mode === "block" && u.kind === "para" && next?.kind === "para" && !/\n[ \t]*\r?\n/.test(gap))` → `false` |
| 364 | 存活 | LogicalOperator | `!/\n/.test(gap) \|\| (mode === "block" && u.kind === "para" && next?.kind === "para" && !/\n[ \t]*\r?\n/.test(gap))` → `!/\n/.test(gap) && mode === "block" && u.kind === "para" && next?.kind === "para" && !/\n[ \t]*\r?\n/.test(gap)` |
| 364 | 存活 | BooleanLiteral | `!/\n[ \t]*\r?\n/.test(gap)` → `/\n[ \t]*\r?\n/.test(gap)` |
| 364 | 無涵蓋 | StringLiteral | `"\n"` → `""` |
| 364 | 存活 | StringLiteral | `"\n\n"` → `""` |
| 364 | 存活 | StringLiteral | `"block"` → `""` |
| 364 | 無涵蓋 | StringLiteral | `"list"` → `""` |
| 364 | 存活 | StringLiteral | `"list"` → `""` |
| 364 | 存活 | StringLiteral | `"para"` → `""` |
| 364 | 存活 | StringLiteral | `"para"` → `""` |
| 364 | 存活 | Regex | `/\n[ \t]*\r?\n/` → `/\n[^ \t]*\r?\n/` |
| 364 | 存活 | Regex | `/\n[ \t]*\r?\n/` → `/\n[ \t]\r?\n/` |
| 364 | 存活 | Regex | `/\n[ \t]*\r?\n/` → `/\n[ \t]*\r\n/` |
| 364 | 存活 | EqualityOperator | `mode === "block"` → `mode !== "block"` |
| 364 | 存活 | ConditionalExpression | `mode === "block"` → `true` |
| 364 | 存活 | ConditionalExpression | `mode === "block" && u.kind === "para"` → `true` |
| 364 | 存活 | LogicalOperator | `mode === "block" && u.kind === "para"` → `mode === "block" \|\| u.kind === "para"` |
| 364 | 存活 | ConditionalExpression | `mode === "block" && u.kind === "para" && next?.kind === "para"` → `true` |
| 364 | 存活 | LogicalOperator | `mode === "block" && u.kind === "para" && next?.kind === "para"` → `mode === "block" && u.kind === "para" \|\| next?.kind === "para"` |
| 364 | 存活 | ConditionalExpression | `mode === "block" && u.kind === "para" && next?.kind === "para" && !/\n[ \t]*\r?\n/.test(gap)` → `false` |
| 364 | 存活 | LogicalOperator | `mode === "block" && u.kind === "para" && next?.kind === "para" && !/\n[ \t]*\r?\n/.test(gap)` → `mode === "block" && u.kind === "para" && next?.kind === "para" \|\| !/\n[ \t]*\r?\n/.test(gap)` |
| 364 | 無涵蓋 | OptionalChaining | `next?.kind` → `next.kind` |
| 364 | 存活 | OptionalChaining | `next?.kind` → `next.kind` |
| 364 | 無涵蓋 | ConditionalExpression | `next?.kind === "list"` → `true` |
| 364 | 無涵蓋 | EqualityOperator | `next?.kind === "list"` → `next?.kind !== "list"` |
| 364 | 存活 | ConditionalExpression | `next?.kind === "para"` → `true` |
| 364 | 存活 | EqualityOperator | `next?.kind === "para"` → `next?.kind !== "para"` |
| 364 | 存活 | ConditionalExpression | `u.kind === "list"` → `true` |
| 364 | 存活 | EqualityOperator | `u.kind === "list"` → `u.kind !== "list"` |
| 364 | 存活 | ConditionalExpression | `u.kind === "list" && next?.kind === "list"` → `true` |
| 364 | 存活 | ConditionalExpression | `u.kind === "list" && next?.kind === "list"` → `false` |
| 364 | 存活 | LogicalOperator | `u.kind === "list" && next?.kind === "list"` → `u.kind === "list" \|\| next?.kind === "list"` |
| 364 | 存活 | ConditionalExpression | `u.kind === "para"` → `true` |
| 364 | 存活 | EqualityOperator | `u.kind === "para"` → `u.kind !== "para"` |
| 373 | 存活 | BooleanLiteral | `true` → `false` |
| 374 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 380 | 存活 | ConditionalExpression | `current === base` → `false` |
| 380 | 存活 | ConditionalExpression | `incoming === base` → `false` |
| 380 | 存活 | ConditionalExpression | `incoming === current` → `false` |
| 380 | 存活 | ConditionalExpression | `incoming === current \|\| current === base` → `false` |
| 380 | 存活 | LogicalOperator | `incoming === current \|\| current === base` → `incoming === current && current === base` |
| 380 | 存活 | ConditionalExpression | `incoming === current \|\| current === base \|\| incoming === base` → `false` |
| 380 | 存活 | LogicalOperator | `incoming === current \|\| current === base \|\| incoming === base` → `(incoming === current \|\| current === base) && incoming === base` |
| 388 | 存活 | MethodExpression | `line.conflicts.every((c) => moved.reduce((rest, key) => rest.replace(key, ""), c.base).trim() === "")` → `line.conflicts.some(c => moved.reduce((rest, key) => rest.replace(key, ""), c.base).trim() === "")` |
| 388 | 存活 | ConditionalExpression | `moved.length === 0` → `false` |
| 388 | 存活 | LogicalOperator | `moved.length === 0 \|\| !line.conflicts.every((c) => moved.reduce((rest, key) => rest.replace(key, ""), c.base).trim() ===…` → `moved.length === 0 && !line.conflicts.every(c => moved.reduce((rest, key) => rest.replace(key, ""), c.base).trim() === "")` |
| 388 | 存活 | ConditionalExpression | `moved.reduce((rest, key) => rest.replace(key, ""), c.base).trim() === ""` → `true` |
| 391 | 存活 | ConditionalExpression | `mergeLossProblems(base, incoming, current, rescued.merged).length === 0` → `true` |
| 397 | 存活 | LogicalOperator | `movedIncoming.size === 0 \|\| movedCurrent.size === 0` → `movedIncoming.size === 0 && movedCurrent.size === 0` |
| 401 | 存活 | ConditionalExpression | `units !== null` → `true` |
| 401 | 存活 | ConditionalExpression | `units.kinds.length === 0` → `true` |
| 402 | 存活 | ConditionalExpression | `mergeLossProblems(base, incoming, current, line.merged).length > 0` → `false` |

## `packages/backend/src/services/eventLog/bodyPatch.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 56 | 存活 | ConditionalExpression | `oldBody === newBody` → `false` |
| 79 | 無涵蓋 | BlockStatement | `{ // Input itself contains lone surrogates (possible via JSON \uD800 // escapes) — no encodable patch exists. Degrade to…` → `{}` |
| 102 | 存活 | ConditionalExpression | `!inversePatch` → `false` |
| 104 | 存活 | MethodExpression | `applied.every((ok) => ok === true)` → `applied.some(ok => ok === true)` |
| 117 | 存活 | ConditionalExpression | `pre !== null` → `true` |

## `packages/backend/src/spine/stampedMerge/anchorUnit.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 21 | 存活 | ConditionalExpression | `typeof v === "number"` → `true` |
| 21 | 存活 | ConditionalExpression | `v <= NODE_MARKDOWN_MAX` → `true` |
| 21 | 存活 | EqualityOperator | `v <= NODE_MARKDOWN_MAX` → `v < NODE_MARKDOWN_MAX` |
| 28 | 存活 | ConditionalExpression | `typeof anchorId !== "string"` → `false` |
| 30 | 存活 | StringLiteral | `"status"` → `""` |
| 30 | 存活 | BooleanLiteral | `false` → `true` |
| 30 | 存活 | ConditionalExpression | `typeof status !== "string"` → `false` |
| 30 | 存活 | LogicalOperator | `typeof status !== "string" \|\| !STATUSES.has(status)` → `typeof status !== "string" && !STATUSES.has(status)` |
| 30 | 存活 | ConditionalExpression | `typeof status !== "string" \|\| !STATUSES.has(status)` → `false` |
| 30 | 存活 | ObjectLiteral | `{ ok: false, reason: "status" }` → `{}` |
| 33 | 存活 | ConditionalExpression | `!((cf === null && ct === null) \|\| span(cf, ct))` → `false` |
| 33 | 存活 | StringLiteral | `"candidate"` → `""` |
| 33 | 存活 | ConditionalExpression | `(cf === null && ct === null) \|\| span(cf, ct)` → `true` |
| 33 | 存活 | ConditionalExpression | `cf === null` → `true` |
| 33 | 存活 | LogicalOperator | `cf === null && ct === null` → `cf === null \|\| ct === null` |
| 33 | 存活 | ConditionalExpression | `ct === null` → `true` |
| 33 | 存活 | ObjectLiteral | `{ ok: false, reason: "candidate" }` → `{}` |
| 34 | 存活 | BooleanLiteral | `false` → `true` |
| 34 | 存活 | ObjectLiteral | `{ ok: false, reason: k }` → `{}` |
| 35 | 無涵蓋 | StringLiteral | `"pending"` → `""` |
| 35 | 無涵蓋 | BooleanLiteral | `false` → `true` |
| 35 | 存活 | ConditionalExpression | `typeof v[keys.pending] !== "boolean"` → `false` |
| 35 | 無涵蓋 | ObjectLiteral | `{ ok: false, reason: "pending" }` → `{}` |
| 48 | 存活 | ConditionalExpression | `cand !== null` → `true` |
| 48 | 存活 | EqualityOperator | `cand !== null` → `cand === null` |
| 48 | 存活 | ConditionalExpression | `cand !== null && (cand === undefined \|\| typeof cand !== "object")` → `false` |
| 48 | 存活 | ConditionalExpression | `cand === undefined` → `false` |
| 48 | 存活 | LogicalOperator | `cand === undefined \|\| typeof cand !== "object"` → `cand === undefined && typeof cand !== "object"` |
| 48 | 存活 | ConditionalExpression | `typeof cand !== "object"` → `false` |
| 66 | 存活 | ArrowFunction | `(x: string, y: string) => x.length - y.length \|\| (x < y ? -1 : x > y ? 1 : 0)` → `() => undefined` |
| 66 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 66 | 存活 | ConditionalExpression | `x < y` → `false` |
| 66 | 存活 | EqualityOperator | `x < y` → `x <= y` |
| 66 | 存活 | ConditionalExpression | `x > y` → `false` |
| 66 | 存活 | ConditionalExpression | `x > y` → `true` |
| 66 | 存活 | EqualityOperator | `x > y` → `x >= y` |
| 66 | 存活 | EqualityOperator | `x > y` → `x <= y` |
| 66 | 存活 | ArithmeticOperator | `x.length - y.length` → `x.length + y.length` |
| 66 | 存活 | ConditionalExpression | `x.length - y.length \|\| (x < y ? -1 : x > y ? 1 : 0)` → `true` |
| 66 | 存活 | ConditionalExpression | `x.length - y.length \|\| (x < y ? -1 : x > y ? 1 : 0)` → `false` |
| 66 | 存活 | LogicalOperator | `x.length - y.length \|\| (x < y ? -1 : x > y ? 1 : 0)` → `x.length - y.length && (x < y ? -1 : x > y ? 1 : 0)` |
| 67 | 存活 | ArrowFunction | `(x, y) => byKey(x.anchorId, y.anchorId)` → `() => undefined` |
| 67 | 存活 | MethodExpression | `[...unit.anchors].sort((x, y) => byKey(x.anchorId, y.anchorId))` → `[...unit.anchors]` |
| 78 | 無涵蓋 | StringLiteral | `"not a text"` → `""` |
| 78 | 無涵蓋 | BooleanLiteral | `false` → `true` |
| 78 | 存活 | ConditionalExpression | `typeof text !== "string"` → `false` |
| 78 | 無涵蓋 | ObjectLiteral | `{ ok: false, reason: "not a text" }` → `{}` |
| 80 | 存活 | ConditionalExpression | `text.length * 3 > ANCHOR_UNIT_BYTES_MAX` → `true` |
| 80 | 存活 | EqualityOperator | `text.length * 3 > ANCHOR_UNIT_BYTES_MAX` → `text.length * 3 >= ANCHOR_UNIT_BYTES_MAX` |
| 83 | 存活 | StringLiteral | `"not an object"` → `""` |
| 83 | 存活 | ConditionalExpression | `typeof v !== "object"` → `false` |
| 83 | 存活 | ObjectLiteral | `{ ok: false, reason: "not an object" }` → `{}` |
| 86 | 存活 | StringLiteral | `"body hash"` → `""` |
| 86 | 存活 | ConditionalExpression | `typeof h !== "string"` → `false` |
| 86 | 存活 | ConditionalExpression | `typeof h !== "string" \|\| !BODY_HASH.test(h)` → `false` |
| 86 | 存活 | LogicalOperator | `typeof h !== "string" \|\| !BODY_HASH.test(h)` → `typeof h !== "string" && !BODY_HASH.test(h)` |
| 86 | 存活 | ObjectLiteral | `{ ok: false, reason: "body hash" }` → `{}` |
| 87 | 無涵蓋 | StringLiteral | `"anchors"` → `""` |
| 87 | 存活 | ConditionalExpression | `a === null` → `false` |
| 87 | 存活 | LogicalOperator | `a === null \|\| typeof a !== "object"` → `a === null && typeof a !== "object"` |
| 87 | 存活 | ConditionalExpression | `a === null \|\| typeof a !== "object"` → `false` |
| 87 | 存活 | LogicalOperator | `a === null \|\| typeof a !== "object" \|\| Array.isArray(a)` → `(a === null \|\| typeof a !== "object") && Array.isArray(a)` |
| 87 | 存活 | ConditionalExpression | `a === null \|\| typeof a !== "object" \|\| Array.isArray(a)` → `false` |
| 87 | 無涵蓋 | BooleanLiteral | `false` → `true` |
| 87 | 存活 | ConditionalExpression | `typeof a !== "object"` → `false` |
| 87 | 無涵蓋 | ObjectLiteral | `{ ok: false, reason: "anchors" }` → `{}` |
| 89 | 存活 | ArrowFunction | `([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)` → `() => undefined` |
| 89 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 89 | 存活 | MethodExpression | `Object.entries(a as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))` → `Object.entries(a as Record<string, unknown>)` |
| 89 | 存活 | ConditionalExpression | `x < y` → `false` |
| 89 | 存活 | EqualityOperator | `x < y` → `x <= y` |
| 89 | 存活 | ConditionalExpression | `x > y` → `true` |
| 89 | 存活 | ConditionalExpression | `x > y` → `false` |
| 89 | 存活 | EqualityOperator | `x > y` → `x >= y` |
| 89 | 存活 | EqualityOperator | `x > y` → `x <= y` |
| 96 | 存活 | ConditionalExpression | `typeof own !== "string"` → `false` |
| 96 | 存活 | ConditionalExpression | `typeof own !== "string" \|\| !BODY_HASH.test(own)` → `false` |
| 96 | 存活 | LogicalOperator | `typeof own !== "string" \|\| !BODY_HASH.test(own)` → `typeof own !== "string" && !BODY_HASH.test(own)` |
| 99 | 存活 | ConditionalExpression | `entry.length === 9` → `true` |
| 99 | 存活 | ConditionalExpression | `r.fact.from !== 0` → `false` |
| 114 | 存活 | MethodExpression | `unit.filter((c) => !c.deleted)` → `unit` |
| 115 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 115 | 存活 | LogicalOperator | `compareStamps(y.stamp, x.stamp) \|\| (x.text < y.text ? -1 : x.text > y.text ? 1 : 0)` → `compareStamps(y.stamp, x.stamp) && (x.text < y.text ? -1 : x.text > y.text ? 1 : 0)` |
| 115 | 無涵蓋 | ConditionalExpression | `x.text < y.text` → `true` |
| 115 | 無涵蓋 | ConditionalExpression | `x.text < y.text` → `false` |
| 115 | 無涵蓋 | EqualityOperator | `x.text < y.text` → `x.text <= y.text` |
| 115 | 無涵蓋 | EqualityOperator | `x.text < y.text` → `x.text >= y.text` |
| 115 | 無涵蓋 | ConditionalExpression | `x.text > y.text` → `true` |
| 115 | 無涵蓋 | ConditionalExpression | `x.text > y.text` → `false` |
| 115 | 無涵蓋 | EqualityOperator | `x.text > y.text` → `x.text >= y.text` |
| 115 | 無涵蓋 | EqualityOperator | `x.text > y.text` → `x.text <= y.text` |
| 118 | 存活 | ConditionalExpression | `f.candidate === null \|\| f.candidate.to <= length` → `true` |
| 118 | 無涵蓋 | ConditionalExpression | `f.candidate.to <= length` → `false` |
| 118 | 無涵蓋 | EqualityOperator | `f.candidate.to <= length` → `f.candidate.to < length` |
| 118 | 無涵蓋 | EqualityOperator | `f.candidate.to <= length` → `f.candidate.to > length` |
| 118 | 存活 | ConditionalExpression | `f.ownHash !== null` → `false` |
| 118 | 存活 | EqualityOperator | `f.to <= length` → `f.to < length` |
| 118 | 存活 | MethodExpression | `u.anchors.every((f) => f.ownHash !== null \|\| (f.to <= length && (f.candidate === null \|\| f.candidate.to <= length)))` → `u.anchors.some(f => f.ownHash !== null \|\| f.to <= length && (f.candidate === null \|\| f.candidate.to <= length))` |
| 132 | 存活 | ArrowFunction | `(f) => f.anchorId` → `() => undefined` |
| 132 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 132 | 存活 | LogicalOperator | `here?.unit.anchors.map((f) => f.anchorId) ?? []` → `here?.unit.anchors.map(f => f.anchorId) && []` |
| 133 | 存活 | BooleanLiteral | `!(f.anchorId in words)` → `f.anchorId in words` |
| 133 | 存活 | BooleanLiteral | `!named.has(f.anchorId)` → `named.has(f.anchorId)` |
| 133 | 存活 | ConditionalExpression | `!named.has(f.anchorId) && !(f.anchorId in words)` → `true` |
| 133 | 存活 | ConditionalExpression | `!named.has(f.anchorId) && !(f.anchorId in words)` → `false` |
| 133 | 存活 | LogicalOperator | `!named.has(f.anchorId) && !(f.anchorId in words)` → `!named.has(f.anchorId) \|\| !(f.anchorId in words)` |
| 133 | 存活 | ArrayDeclaration | `[f.quote, f.prefix, f.suffix]` → `[]` |
| 134 | 存活 | OptionalChaining | `heads[0]?.unit` → `heads[0].unit` |

## `packages/backend/src/spine/stampedMerge/body.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 31 | 存活 | MethodExpression | `unit.filter((x) => !x.deleted)` → `unit` |
| 33 | 存活 | ConditionalExpression | `!newest` → `false` |
| 33 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 33 | 無涵蓋 | StringLiteral | `"single"` → `""` |
| 33 | 無涵蓋 | ObjectLiteral | `{ kind: "single", text: "" }` → `{}` |
| 35 | 存活 | UnaryOperator | `-1` → `+1` |
| 62 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 62 | 存活 | ConditionalExpression | `x.anchorId < y.anchorId` → `false` |
| 62 | 存活 | EqualityOperator | `x.anchorId < y.anchorId` → `x.anchorId <= y.anchorId` |
| 62 | 存活 | ConditionalExpression | `x.anchorId > y.anchorId` → `true` |
| 62 | 存活 | ConditionalExpression | `x.anchorId > y.anchorId` → `false` |
| 62 | 存活 | EqualityOperator | `x.anchorId > y.anchorId` → `x.anchorId >= y.anchorId` |
| 62 | 存活 | EqualityOperator | `x.anchorId > y.anchorId` → `x.anchorId <= y.anchorId` |
| 72 | 存活 | ConditionalExpression | `!had \|\| factText(f) < factText(had)` → `true` |
| 72 | 存活 | ConditionalExpression | `factText(f) < factText(had)` → `false` |
| 72 | 存活 | EqualityOperator | `factText(f) < factText(had)` → `factText(f) <= factText(had)` |
| 72 | 存活 | EqualityOperator | `factText(f) < factText(had)` → `factText(f) >= factText(had)` |
| 88 | 存活 | OptionalChaining | `h?.text` → `h.text` |
| 88 | 存活 | MethodExpression | `m.heads.filter((h) => typeof h?.text === "string" && Array.isArray(h.anchors))` → `m.heads` |
| 88 | 存活 | ConditionalExpression | `typeof h?.text === "string"` → `true` |
| 88 | 存活 | ConditionalExpression | `typeof h?.text === "string" && Array.isArray(h.anchors)` → `true` |
| 88 | 存活 | LogicalOperator | `typeof h?.text === "string" && Array.isArray(h.anchors)` → `typeof h?.text === "string" \|\| Array.isArray(h.anchors)` |
| 90 | 存活 | ConditionalExpression | `h.text === m.merged` → `false` |
| 90 | 存活 | ConditionalExpression | `m.base === null` → `false` |
| 92 | 存活 | MethodExpression | `[...new Set(placed.flatMap((p) => [...p.anchors.keys()]))].sort()` → `[...new Set(placed.flatMap(p => [...p.anchors.keys()]))]` |
| 98 | 存活 | EqualityOperator | `factText(x) < factText(y)` → `factText(x) <= factText(y)` |
| 98 | 存活 | EqualityOperator | `factText(x) < factText(y)` → `factText(x) >= factText(y)` |
| 103 | 存活 | StringLiteral | `"valid"` → `""` |
| 103 | 存活 | ArrowFunction | `(a) => a.status === "valid" && a.quote === m.merged.slice(a.from, a.to)` → `() => undefined` |
| 103 | 存活 | ConditionalExpression | `a.quote === m.merged.slice(a.from, a.to)` → `true` |
| 103 | 存活 | EqualityOperator | `a.quote === m.merged.slice(a.from, a.to)` → `a.quote !== m.merged.slice(a.from, a.to)` |
| 103 | 存活 | EqualityOperator | `a.status === "valid"` → `a.status !== "valid"` |
| 103 | 存活 | ConditionalExpression | `a.status === "valid"` → `true` |
| 103 | 存活 | ConditionalExpression | `a.status === "valid" && a.quote === m.merged.slice(a.from, a.to)` → `true` |
| 103 | 存活 | ConditionalExpression | `a.status === "valid" && a.quote === m.merged.slice(a.from, a.to)` → `false` |
| 103 | 存活 | LogicalOperator | `a.status === "valid" && a.quote === m.merged.slice(a.from, a.to)` → `a.status === "valid" \|\| a.quote === m.merged.slice(a.from, a.to)` |
| 103 | 存活 | MethodExpression | `m.merged.slice(a.from, a.to)` → `m.merged` |
| 107 | 存活 | StringLiteral | `"valid"` → `""` |
| 107 | 存活 | ConditionalExpression | `a.status === "valid"` → `false` |
| 107 | 存活 | MethodExpression | `distinct.map((a) => (a.status === "valid" ? { from: a.from, to: a.to } : a.candidate)).filter((p): p is { from: number; …` → `distinct.map(a => a.status === "valid" ? { from: a.from, to: a.to } : a.candidate).filter((p): p is { from: number; to: number; } => p !== null)` |
| 108 | 存活 | ArrowFunction | `(x, y) => x.from - y.from \|\| x.to - y.to` → `() => undefined` |
| 108 | 存活 | ArithmeticOperator | `x.from - y.from` → `x.from + y.from` |
| 108 | 存活 | ConditionalExpression | `x.from - y.from \|\| x.to - y.to` → `true` |
| 108 | 存活 | ConditionalExpression | `x.from - y.from \|\| x.to - y.to` → `false` |
| 108 | 存活 | LogicalOperator | `x.from - y.from \|\| x.to - y.to` → `x.from - y.from && x.to - y.to` |
| 108 | 存活 | ArithmeticOperator | `x.to - y.to` → `x.to + y.to` |
| 110 | 存活 | BooleanLiteral | `false` → `true` |
| 112 | 存活 | MethodExpression | `out.sort(byId)` → `out` |
| 120 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 121 | 存活 | MethodExpression | `[...factsOfVersion(anchorsOf(c)).values()].sort(byId)` → `[...factsOfVersion(anchorsOf(c)).values()]` |
| 123 | 存活 | StringLiteral | `"single"` → `""` |
| 123 | 存活 | ConditionalExpression | `r.kind === "single"` → `false` |
| 123 | 存活 | EqualityOperator | `r.kind === "single"` → `r.kind !== "single"` |
| 123 | 存活 | ConditionalExpression | `r.kind === "single" \|\| r.kind === "needs-decision"` → `true` |
| 124 | 存活 | ArrowFunction | `(a, b) => compareStamps(b.stamp, a.stamp)` → `() => undefined` |
| 124 | 存活 | MethodExpression | `[...unit].filter((x) => !x.deleted)` → `[...unit]` |
| 124 | 存活 | MethodExpression | `[...unit].filter((x) => !x.deleted).sort((a, b) => compareStamps(b.stamp, a.stamp))` → `[...unit].filter(x => !x.deleted)` |
| 124 | 存活 | ConditionalExpression | `c.value === r.text` → `true` |
| 125 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 127 | 存活 | BooleanLiteral | `!x.deleted` → `x.deleted` |
| 127 | 存活 | ArrowFunction | `(c) => ({ text: c.value as string, anchors: anchorsOf(c) })` → `() => undefined` |
| 127 | 存活 | ArrowFunction | `(x) => !x.deleted` → `() => undefined` |
| 127 | 存活 | MethodExpression | `unit.filter((x) => !x.deleted)` → `unit` |
| 127 | 存活 | ObjectLiteral | `{ text: c.value as string, anchors: anchorsOf(c) }` → `{}` |
| 136 | 存活 | ConditionalExpression | `head.text === null` → `false` |
| 138 | 存活 | ConditionalExpression | `!p.ok` → `false` |
| 138 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 139 | 存活 | ConditionalExpression | `a.ownHash === null` → `true` |
| 139 | 存活 | MethodExpression | `p.unit.anchors.filter((a) => a.ownHash === null)` → `p.unit.anchors` |
| 139 | 存活 | MethodExpression | `p.unit.anchors.filter((a) => a.ownHash === null).map(({ ownHash: _own, ...f }) => f).sort(byId)` → `p.unit.anchors.filter(a => a.ownHash === null).map(({ ownHash: _own, ...f }) => f)` |

## `packages/backend/src/spine/stampedMerge/rows.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 20 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 21 | 存活 | ConditionalExpression | `typeof value !== "string"` → `false` |
| 23 | 無涵蓋 | BlockStatement | `{ return null; }` → `{}` |
| 24 | 存活 | ConditionalExpression | `o === null` → `false` |
| 24 | 存活 | ConditionalExpression | `o === null \|\| typeof o !== "object"` → `false` |
| 24 | 存活 | LogicalOperator | `o === null \|\| typeof o !== "object"` → `o === null && typeof o !== "object"` |
| 24 | 存活 | ConditionalExpression | `o === null \|\| typeof o !== "object" \|\| Array.isArray(o)` → `false` |
| 24 | 存活 | LogicalOperator | `o === null \|\| typeof o !== "object" \|\| Array.isArray(o)` → `(o === null \|\| typeof o !== "object") && Array.isArray(o)` |
| 24 | 存活 | ConditionalExpression | `typeof o !== "object"` → `false` |
| 27 | 存活 | ConditionalExpression | `r[c] !== undefined` → `true` |
| 36 | 存活 | LogicalOperator | `a.deleted \|\| b.deleted` → `a.deleted && b.deleted` |
| 36 | 存活 | ConditionalExpression | `a.deleted \|\| b.deleted` → `false` |
| 36 | 存活 | ConditionalExpression | `a.deleted \|\| b.deleted \|\| a.valueless` → `false` |
| 36 | 存活 | LogicalOperator | `a.deleted \|\| b.deleted \|\| a.valueless` → `(a.deleted \|\| b.deleted) && a.valueless` |
| 36 | 存活 | ConditionalExpression | `a.deleted \|\| b.deleted \|\| a.valueless \|\| b.valueless` → `false` |
| 36 | 存活 | LogicalOperator | `a.deleted \|\| b.deleted \|\| a.valueless \|\| b.valueless` → `(a.deleted \|\| b.deleted \|\| a.valueless) && b.valueless` |
| 36 | 存活 | ConditionalExpression | `a.deleted \|\| b.deleted \|\| a.valueless \|\| b.valueless \|\| canonical(a.value) === canonical(b.value)` → `false` |
| 36 | 存活 | LogicalOperator | `a.deleted \|\| b.deleted \|\| a.valueless \|\| b.valueless \|\| canonical(a.value) === canonical(b.value)` → `(a.deleted \|\| b.deleted \|\| a.valueless \|\| b.valueless) && canonical(a.value) === canonical(b.value)` |
| 36 | 存活 | ConditionalExpression | `canonical(a.value) === canonical(b.value)` → `false` |
| 38 | 存活 | ConditionalExpression | `!x \|\| !y` → `false` |
| 38 | 存活 | LogicalOperator | `!x \|\| !y` → `!x && !y` |
| 38 | 存活 | ConditionalExpression | `x.names === y.names` → `false` |
| 75 | 存活 | MethodExpression | `(star ?? []).filter((h) => !h.deleted)` → `star ?? []` |
| 75 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 76 | 存活 | ConditionalExpression | `star && !star[0]!.deleted` → `true` |
| 76 | 存活 | LogicalOperator | `star && !star[0]!.deleted` → `star \|\| !star[0]!.deleted` |
| 77 | 存活 | ConditionalExpression | `!row` → `false` |
| 78 | 存活 | ArrowFunction | `(h) => stampKey(h.stamp)` → `() => undefined` |
| 82 | 無涵蓋 | BooleanLiteral | `!aliveKeys.has(stampKey(c.stamp))` → `aliveKeys.has(stampKey(c.stamp))` |
| 82 | 存活 | BooleanLiteral | `!isJsonKey(field)` → `isJsonKey(field)` |
| 82 | 存活 | ConditionalExpression | `!isJsonKey(field) && c.stamp.origin !== GENESIS_STAMP_ORIGIN` → `true` |
| 82 | 存活 | LogicalOperator | `!isJsonKey(field) && c.stamp.origin !== GENESIS_STAMP_ORIGIN` → `!isJsonKey(field) \|\| c.stamp.origin !== GENESIS_STAMP_ORIGIN` |
| 82 | 存活 | ConditionalExpression | `!isJsonKey(field) && c.stamp.origin !== GENESIS_STAMP_ORIGIN && Object.keys(c.saw).length === 0 && c.meta === undefined …` → `false` |
| 82 | 存活 | ArrowFunction | `(c: Cell, field: string) => !isJsonKey(field) && c.stamp.origin !== GENESIS_STAMP_ORIGIN && Object.keys(c.saw).length ==…` → `() => undefined` |
| 82 | 無涵蓋 | ConditionalExpression | `c.meta === undefined` → `true` |
| 82 | 無涵蓋 | EqualityOperator | `c.meta === undefined` → `c.meta !== undefined` |
| 82 | 存活 | ConditionalExpression | `c.stamp.origin !== GENESIS_STAMP_ORIGIN` → `true` |
| 82 | 存活 | EqualityOperator | `c.stamp.origin !== GENESIS_STAMP_ORIGIN` → `c.stamp.origin === GENESIS_STAMP_ORIGIN` |
| 85 | 存活 | BooleanLiteral | `false` → `true` |
| 85 | 存活 | ConditionalExpression | `v !== undefined` → `true` |
| 86 | 存活 | MethodExpression | `(own.get(field) ?? []).filter((c) => !staleCreation(c, field))` → `own.get(field) ?? []` |
| 90 | 存活 | LogicalOperator | `out.has("parent") && out.has("sort")` → `out.has("parent") \|\| out.has("sort")` |
| 94 | 存活 | UnaryOperator | `-1` → `+1` |
| 94 | 存活 | ConditionalExpression | `a < b` → `true` |
| 94 | 存活 | ConditionalExpression | `a < b` → `false` |
| 94 | 存活 | EqualityOperator | `a < b` → `a <= b` |
| 94 | 存活 | EqualityOperator | `a < b` → `a >= b` |
| 94 | 存活 | ConditionalExpression | `a > b` → `true` |
| 94 | 存活 | ConditionalExpression | `a > b` → `false` |
| 94 | 存活 | EqualityOperator | `a > b` → `a >= b` |
| 94 | 存活 | EqualityOperator | `a > b` → `a <= b` |
| 98 | 存活 | LogicalOperator | `!local \|\| cleared.size === 0` → `!local && cleared.size === 0` |
| 98 | 存活 | ConditionalExpression | `cleared.size === 0` → `false` |
| 102 | 存活 | ConditionalExpression | `!a \|\| !b` → `false` |
| 102 | 存活 | LogicalOperator | `!a \|\| !b` → `!a && !b` |
| 117 | 存活 | ArrayDeclaration | `[...(rawIncoming.star ?? []), ...[...rawIncoming.own.values()].flat()]` → `[]` |
| 117 | 存活 | ArrayDeclaration | `[...rawIncoming.own.values()]` → `[]` |
| 117 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 117 | 存活 | ConditionalExpression | `r` → `false` |
| 117 | 存活 | LogicalOperator | `rawIncoming.star ?? []` → `rawIncoming.star && []` |
| 117 | 存活 | BlockStatement | `{ const r = rejectReason(c); if (r) return { rejected: r }; }` → `{}` |
| 117 | 無涵蓋 | ObjectLiteral | `{ rejected: r }` → `{}` |
| 123 | 存活 | MethodExpression | `u.some((c) => c.deleted)` → `u.every(c => c.deleted)` |
| 127 | 存活 | ConditionalExpression | `!a \|\| !b` → `false` |
| 127 | 存活 | LogicalOperator | `!a \|\| !b` → `!a && !b` |
| 132 | 無涵蓋 | StringLiteral | `"*"` → `""` |
| 132 | 無涵蓋 | StringLiteral | `"same-stamp-different-content"` → `""` |
| 132 | 存活 | ConditionalExpression | `clash(local.star, incoming.star, true)` → `false` |
| 132 | 存活 | BooleanLiteral | `true` → `false` |
| 132 | 無涵蓋 | ObjectLiteral | `{ rejected: "same-stamp-different-content", unit: "*" }` → `{}` |
| 140 | 存活 | LogicalOperator | `creationKeyOf(local?.star).has(key) && local?.creation.has(field)` → `creationKeyOf(local?.star).has(key) \|\| local?.creation.has(field)` |
| 140 | 存活 | OptionalChaining | `local?.creation` → `local.creation` |
| 143 | 存活 | LogicalOperator | `how && theirs !== undefined` → `how \|\| theirs !== undefined` |
| 143 | 存活 | ConditionalExpression | `how && theirs !== undefined && ours !== undefined` → `false` |
| 143 | 無涵蓋 | ConditionalExpression | `ours !== undefined` → `true` |
| 143 | 無涵蓋 | EqualityOperator | `ours !== undefined` → `ours === undefined` |
| 143 | 存活 | ConditionalExpression | `theirs !== undefined` → `true` |
| 143 | 存活 | EqualityOperator | `theirs !== undefined` → `theirs === undefined` |
| 143 | 無涵蓋 | BlockStatement | `{ const w = writtenCopy({ stamp: head.stamp, saw: {}, deleted: false, value: theirs }, { stamp: head.stamp, saw: {}, del…` → `{}` |
| 144 | 無涵蓋 | BooleanLiteral | `false` → `true` |
| 144 | 無涵蓋 | BooleanLiteral | `false` → `true` |
| 144 | 無涵蓋 | ObjectLiteral | `{ stamp: head.stamp, saw: {}, deleted: false, value: ours }` → `{}` |
| 144 | 無涵蓋 | ObjectLiteral | `{ stamp: head.stamp, saw: {}, deleted: false, value: theirs }` → `{}` |
| 145 | 無涵蓋 | ConditionalExpression | `w` → `true` |
| 145 | 無涵蓋 | ConditionalExpression | `w` → `false` |
| 149 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 149 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 154 | 存活 | ConditionalExpression | `cells.length` → `true` |
| 157 | 存活 | ArrowFunction | `(head: Cell, field: string): string \| null \| undefined => (creationKeyOf(rawLocal?.star).has(stampKey(head.stamp)) ? raw…` → `() => undefined` |
| 157 | 存活 | OptionalChaining | `rawLocal?.creation` → `rawLocal.creation` |
| 157 | 存活 | OptionalChaining | `rawLocal?.star` → `rawLocal.star` |
| 159 | 存活 | MethodExpression | `[...names].sort(SORT)` → `[...names]` |
| 160 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 161 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 161 | 存活 | LogicalOperator | `incoming.star ?? []` → `incoming.star && []` |
| 162 | 存活 | ConditionalExpression | `!local?.star \|\| JSON.stringify(local.star.map((c) => [c.stamp, c.deleted])) !== JSON.stringify(star.map((c) => [c.stamp,…` → `false` |
| 162 | 存活 | ConditionalExpression | `!local?.star \|\| JSON.stringify(local.star.map((c) => [c.stamp, c.deleted])) !== JSON.stringify(star.map((c) => [c.stamp,…` → `true` |
| 162 | 存活 | ArrowFunction | `(c) => [c.stamp, c.deleted]` → `() => undefined` |
| 162 | 存活 | ArrowFunction | `(c) => [c.stamp, c.deleted]` → `() => undefined` |
| 162 | 存活 | ConditionalExpression | `JSON.stringify(local.star.map((c) => [c.stamp, c.deleted])) !== JSON.stringify(star.map((c) => [c.stamp, c.deleted]))` → `false` |
| 162 | 存活 | EqualityOperator | `JSON.stringify(local.star.map((c) => [c.stamp, c.deleted])) !== JSON.stringify(star.map((c) => [c.stamp, c.deleted]))` → `JSON.stringify(local.star.map(c => [c.stamp, c.deleted])) === JSON.stringify(star.map(c => [c.stamp, c.deleted]))` |
| 162 | 存活 | ArrayDeclaration | `[c.stamp, c.deleted]` → `[]` |
| 162 | 存活 | ArrayDeclaration | `[c.stamp, c.deleted]` → `[]` |
| 163 | 存活 | StringLiteral | `"*"` → `""` |
| 163 | 存活 | StringLiteral | `"same"` → `""` |
| 163 | 存活 | ConditionalExpression | `starResult.outcome !== "same"` → `false` |
| 163 | 存活 | EqualityOperator | `starResult.outcome !== "same"` → `starResult.outcome === "same"` |
| 163 | 存活 | ConditionalExpression | `starResult.outcome !== "same" \|\| starResult.write` → `false` |
| 163 | 存活 | LogicalOperator | `starResult.outcome !== "same" \|\| starResult.write` → `starResult.outcome !== "same" && starResult.write` |
| 163 | 存活 | ConditionalExpression | `starResult.outcome !== "same" \|\| starResult.write \|\| starChanged` → `true` |
| 163 | 存活 | ConditionalExpression | `starResult.outcome !== "same" \|\| starResult.write \|\| starChanged` → `false` |
| 163 | 存活 | LogicalOperator | `starResult.outcome !== "same" \|\| starResult.write \|\| starChanged` → `(starResult.outcome !== "same" \|\| starResult.write) && starChanged` |
| 163 | 存活 | ObjectLiteral | `{ field: "*", result: starResult }` → `{}` |
| 168 | 存活 | EqualityOperator | `stampKey(was.stamp) === stampKey(unit[0]!.stamp)` → `stampKey(was.stamp) !== stampKey(unit[0]!.stamp)` |
| 168 | 存活 | ConditionalExpression | `stampKey(was.stamp) === stampKey(unit[0]!.stamp)` → `true` |
| 168 | 存活 | LogicalOperator | `was && how` → `was \|\| how` |
| 168 | 存活 | ConditionalExpression | `was && how && stampKey(was.stamp) === stampKey(unit[0]!.stamp) && writtenCopy(was, unit[0]!, how)` → `false` |
| 169 | 存活 | ArrayDeclaration | `[...(incoming.own.get(f) ?? [])]` → `[]` |
| 170 | 存活 | ConditionalExpression | `r.outcome !== "same"` → `false` |
| 170 | 存活 | LogicalOperator | `r.outcome !== "same" \|\| r.write` → `r.outcome !== "same" && r.write` |
| 172 | 存活 | ConditionalExpression | `!!local?.star && !local.star[0]!.deleted` → `true` |
| 172 | 存活 | ConditionalExpression | `!!local?.star && !local.star[0]!.deleted` → `false` |
| 172 | 存活 | BooleanLiteral | `!local.star[0]!.deleted` → `local.star[0]!.deleted` |
| 173 | 存活 | ArrowFunction | `([field, cells]) => ({ field, cells: [...cells] })` → `() => undefined` |
| 173 | 存活 | ArrayDeclaration | `[...cells]` → `[]` |
| 173 | 存活 | ArrayDeclaration | `[...mergedOwn]` → `[]` |
| 173 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 173 | 存活 | ObjectLiteral | `{ field, cells: [...cells] }` → `{}` |
| 174 | 存活 | BooleanLiteral | `!existedBefore` → `existedBefore` |
| 174 | 存活 | BooleanLiteral | `!exists` → `exists` |
| 174 | 存活 | ConditionalExpression | `!exists && existedBefore` → `true` |
| 174 | 存活 | ConditionalExpression | `!exists && existedBefore` → `false` |
| 174 | 存活 | LogicalOperator | `!exists && existedBefore` → `!exists \|\| existedBefore` |
| 174 | 存活 | ConditionalExpression | `exists && !existedBefore` → `true` |
| 174 | 存活 | ConditionalExpression | `exists && !existedBefore` → `false` |
| 174 | 存活 | LogicalOperator | `exists && !existedBefore` → `exists \|\| !existedBefore` |

## `packages/backend/src/spine/stampedMerge/rules/focus.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 12 | 存活 | EqualityOperator | `a.id < b.id` → `a.id <= b.id` |
| 12 | 存活 | EqualityOperator | `a.id < b.id` → `a.id >= b.id` |
| 12 | 存活 | ConditionalExpression | `a.id > b.id` → `true` |
| 12 | 存活 | ConditionalExpression | `a.id > b.id` → `false` |
| 12 | 存活 | EqualityOperator | `a.id > b.id` → `a.id >= b.id` |
| 12 | 存活 | EqualityOperator | `a.id > b.id` → `a.id <= b.id` |
| 15 | 存活 | EqualityOperator | `a.id < b.id` → `a.id <= b.id` |

## `packages/backend/src/spine/stampedMerge/rules/functionRefs.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 24 | 存活 | EqualityOperator | `a < b` → `a <= b` |
| 24 | 存活 | EqualityOperator | `a < b` → `a >= b` |
| 26 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 26 | 無涵蓋 | ConditionalExpression | `a.id < b.id` → `true` |
| 26 | 無涵蓋 | ConditionalExpression | `a.id < b.id` → `false` |
| 26 | 無涵蓋 | EqualityOperator | `a.id < b.id` → `a.id <= b.id` |
| 26 | 無涵蓋 | EqualityOperator | `a.id < b.id` → `a.id >= b.id` |
| 27 | 存活 | MethodExpression | `[...new Set(g.flatMap((r) => Object.keys(r.config)))].sort()` → `[...new Set(g.flatMap(r => Object.keys(r.config)))]` |

## `packages/backend/src/spine/stampedMerge/rules/moveCycle.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 11 | 存活 | MethodExpression | `[...parents.keys()].sort()` → `[...parents.keys()]` |
| 12 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 14 | 存活 | ConditionalExpression | `n !== null` → `true` |
| 15 | 存活 | MethodExpression | `path.slice(at.get(n)!)` → `path` |
| 28 | 存活 | EqualityOperator | `guard <= links.length` → `guard < links.length` |
| 28 | 存活 | UpdateOperator | `guard++` → `guard--` |
| 35 | 存活 | CallExpression | `reverted.add(cut.note);` → `;` |
| 41 | 存活 | MethodExpression | `needsDecision.sort()` → `needsDecision` |

## `packages/backend/src/spine/stampedMerge/rules/names.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 14 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 14 | 無涵蓋 | ConditionalExpression | `a.id < b.id` → `true` |
| 14 | 無涵蓋 | ConditionalExpression | `a.id < b.id` → `false` |
| 14 | 無涵蓋 | EqualityOperator | `a.id < b.id` → `a.id <= b.id` |
| 14 | 無涵蓋 | EqualityOperator | `a.id < b.id` → `a.id >= b.id` |
| 14 | 無涵蓋 | ConditionalExpression | `a.id > b.id` → `true` |
| 14 | 無涵蓋 | ConditionalExpression | `a.id > b.id` → `false` |
| 14 | 無涵蓋 | EqualityOperator | `a.id > b.id` → `a.id >= b.id` |
| 14 | 無涵蓋 | EqualityOperator | `a.id > b.id` → `a.id <= b.id` |
| 26 | 存活 | ArrowFunction | `([a], [b]) => (a < b ? -1 : 1)` → `() => undefined` |
| 26 | 存活 | UnaryOperator | `-1` → `+1` |
| 26 | 存活 | MethodExpression | `[...groups].sort(([a], [b]) => (a < b ? -1 : 1))` → `[...groups]` |
| 26 | 存活 | ConditionalExpression | `a < b` → `true` |
| 26 | 存活 | ConditionalExpression | `a < b` → `false` |
| 26 | 存活 | EqualityOperator | `a < b` → `a <= b` |
| 26 | 存活 | EqualityOperator | `a < b` → `a >= b` |
| 64 | 存活 | StringLiteral | `""` → `"Stryker was here!"` |
| 65 | 存活 | MethodExpression | `[...r.shown.keys()].filter((id) => byId.get(id)!.published !== null).sort()` → `[...r.shown.keys()].filter(id => byId.get(id)!.published !== null)` |

## `packages/backend/src/spine/stampedMerge/rules/permission.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 15 | 存活 | ConditionalExpression | `c.actor === actor` → `true` |
| 15 | 存活 | EqualityOperator | `compareStamps(c.stamp, at) < 0` → `compareStamps(c.stamp, at) <= 0` |
| 15 | 存活 | EqualityOperator | `compareStamps(c.stamp, best.stamp) > 0` → `compareStamps(c.stamp, best.stamp) >= 0` |
| 30 | 存活 | EqualityOperator | `nowMs - lastSyncedAtMs > limitMs` → `nowMs - lastSyncedAtMs >= limitMs` |

## `packages/backend/src/spine/stampedMerge/rules/place.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 17 | 存活 | OptionalChaining | `parent?.[0]` → `parent[0]` |
| 18 | 存活 | ConditionalExpression | `!p \|\| isGenesis(p)` → `false` |
| 18 | 存活 | LogicalOperator | `!p \|\| isGenesis(p)` → `!p && isGenesis(p)` |
| 18 | 存活 | ConditionalExpression | `!p \|\| isGenesis(p) \|\| sort.length < 2` → `false` |
| 18 | 存活 | LogicalOperator | `!p \|\| isGenesis(p) \|\| sort.length < 2` → `(!p \|\| isGenesis(p)) && sort.length < 2` |
| 18 | 存活 | ConditionalExpression | `sort.length < 2` → `false` |
| 20 | 存活 | ConditionalExpression | `!tied \|\| tied === sort[0]` → `false` |
| 20 | 存活 | LogicalOperator | `!tied \|\| tied === sort[0]` → `!tied && tied === sort[0]` |
| 20 | 存活 | ConditionalExpression | `tied === sort[0]` → `false` |
| 21 | 存活 | ConditionalExpression | `h !== tied` → `true` |
| 21 | 存活 | MethodExpression | `sort.filter((h) => h !== tied)` → `sort` |

## `packages/backend/src/spine/stampedMerge/rules/space.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 29 | 無涵蓋 | BlockStatement | `{ const parents = new Map<string, string \| null>(); for (const [id, r] of rows) parents.set(id, r.parent !== null && row…` → `{}` |
| 31 | 無涵蓋 | ConditionalExpression | `r.parent !== null` → `true` |
| 31 | 無涵蓋 | EqualityOperator | `r.parent !== null` → `r.parent === null` |
| 31 | 無涵蓋 | ConditionalExpression | `r.parent !== null && rows.has(r.parent)` → `true` |
| 31 | 無涵蓋 | ConditionalExpression | `r.parent !== null && rows.has(r.parent)` → `false` |
| 31 | 無涵蓋 | LogicalOperator | `r.parent !== null && rows.has(r.parent)` → `r.parent !== null \|\| rows.has(r.parent)` |
| 32 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 32 | 無涵蓋 | ConditionalExpression | `loopMembers(parents).size === 0` → `true` |
| 32 | 無涵蓋 | ConditionalExpression | `loopMembers(parents).size === 0` → `false` |
| 32 | 無涵蓋 | EqualityOperator | `loopMembers(parents).size === 0` → `loopMembers(parents).size !== 0` |
| 32 | 無涵蓋 | ObjectLiteral | `{ parents, missing: [] }` → `{}` |
| 36 | 無涵蓋 | ArrowFunction | `(id) => ({ ...linkOf(id), note: id, parent: parents.get(id) ?? null })` → `() => undefined` |
| 36 | 無涵蓋 | ArrayDeclaration | `[...rows.keys()]` → `[]` |
| 36 | 無涵蓋 | MethodExpression | `[...rows.keys()].sort()` → `[...rows.keys()]` |
| 36 | 無涵蓋 | LogicalOperator | `parents.get(id) ?? null` → `parents.get(id) && null` |
| 36 | 無涵蓋 | ObjectLiteral | `{ ...linkOf(id), note: id, parent: parents.get(id) ?? null }` → `{}` |
| 38 | 無涵蓋 | BlockStatement | `{ if (!rows.has(id)) continue; if (p !== null && !rows.has(p)) missing.add(p); parents.set(id, p !== null && rows.has(p)…` → `{}` |
| 39 | 無涵蓋 | BooleanLiteral | `!rows.has(id)` → `rows.has(id)` |
| 39 | 無涵蓋 | ConditionalExpression | `!rows.has(id)` → `true` |
| 39 | 無涵蓋 | ConditionalExpression | `!rows.has(id)` → `false` |
| 40 | 無涵蓋 | BooleanLiteral | `!rows.has(p)` → `rows.has(p)` |
| 40 | 無涵蓋 | CallExpression | `missing.add(p);` → `;` |
| 40 | 無涵蓋 | ConditionalExpression | `p !== null` → `true` |
| 40 | 無涵蓋 | EqualityOperator | `p !== null` → `p === null` |
| 40 | 無涵蓋 | ConditionalExpression | `p !== null && !rows.has(p)` → `true` |
| 40 | 無涵蓋 | ConditionalExpression | `p !== null && !rows.has(p)` → `false` |
| 40 | 無涵蓋 | LogicalOperator | `p !== null && !rows.has(p)` → `p !== null \|\| !rows.has(p)` |
| 41 | 無涵蓋 | ConditionalExpression | `p !== null` → `true` |
| 41 | 無涵蓋 | EqualityOperator | `p !== null` → `p === null` |
| 41 | 無涵蓋 | ConditionalExpression | `p !== null && rows.has(p)` → `true` |
| 41 | 無涵蓋 | ConditionalExpression | `p !== null && rows.has(p)` → `false` |
| 41 | 無涵蓋 | LogicalOperator | `p !== null && rows.has(p)` → `p !== null \|\| rows.has(p)` |
| 43 | 無涵蓋 | ArrayDeclaration | `[...missing]` → `[]` |
| 43 | 無涵蓋 | MethodExpression | `[...missing].sort()` → `[...missing]` |
| 43 | 無涵蓋 | ObjectLiteral | `{ parents, missing: [...missing].sort() }` → `{}` |
| 47 | 無涵蓋 | BlockStatement | `{ const parents = new Map<string, string \| null>(); for (const [id, r] of rows) parents.set(id, r.parent !== null && row…` → `{}` |
| 49 | 無涵蓋 | ConditionalExpression | `r.parent !== null` → `true` |
| 49 | 無涵蓋 | EqualityOperator | `r.parent !== null` → `r.parent === null` |
| 49 | 無涵蓋 | ConditionalExpression | `r.parent !== null && rows.has(r.parent)` → `true` |
| 49 | 無涵蓋 | ConditionalExpression | `r.parent !== null && rows.has(r.parent)` → `false` |
| 49 | 無涵蓋 | LogicalOperator | `r.parent !== null && rows.has(r.parent)` → `r.parent !== null \|\| rows.has(r.parent)` |
| 50 | 無涵蓋 | ArrayDeclaration | `[...loopMembers(parents)]` → `[]` |
| 50 | 無涵蓋 | MethodExpression | `[...loopMembers(parents)].sort()` → `[...loopMembers(parents)]` |
| 54 | 無涵蓋 | BlockStatement | `{ const out = new Set<string>(), done = new Set<string>(); for (const start of [...parents.keys()].sort()) { if (done.ha…` → `{}` |
| 56 | 無涵蓋 | ArrayDeclaration | `[...parents.keys()]` → `[]` |
| 56 | 無涵蓋 | MethodExpression | `[...parents.keys()].sort()` → `[...parents.keys()]` |
| 56 | 無涵蓋 | BlockStatement | `{ if (done.has(start)) continue; const path: string[] = [], at = new Map<string, number>(); let n: string \| null \| undef…` → `{}` |
| 57 | 無涵蓋 | ConditionalExpression | `done.has(start)` → `true` |
| 57 | 無涵蓋 | ConditionalExpression | `done.has(start)` → `false` |
| 58 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 60 | 無涵蓋 | BooleanLiteral | `!at.has(n)` → `at.has(n)` |
| 60 | 無涵蓋 | BooleanLiteral | `!done.has(n)` → `done.has(n)` |
| 60 | 無涵蓋 | CallExpression | `at.set(n, path.length);` → `;` |
| 60 | 無涵蓋 | ConditionalExpression | `n !== null` → `true` |
| 60 | 無涵蓋 | EqualityOperator | `n !== null` → `n === null` |
| 60 | 無涵蓋 | ConditionalExpression | `n !== null && n !== undefined` → `true` |
| 60 | 無涵蓋 | LogicalOperator | `n !== null && n !== undefined` → `n !== null \|\| n !== undefined` |
| 60 | 無涵蓋 | ConditionalExpression | `n !== null && n !== undefined && !done.has(n)` → `true` |
| 60 | 無涵蓋 | LogicalOperator | `n !== null && n !== undefined && !done.has(n)` → `n !== null && n !== undefined \|\| !done.has(n)` |
| 60 | 無涵蓋 | ConditionalExpression | `n !== null && n !== undefined && !done.has(n) && !at.has(n)` → `false` |
| 60 | 無涵蓋 | LogicalOperator | `n !== null && n !== undefined && !done.has(n) && !at.has(n)` → `n !== null && n !== undefined && !done.has(n) \|\| !at.has(n)` |
| 60 | 無涵蓋 | ConditionalExpression | `n !== undefined` → `true` |
| 60 | 無涵蓋 | EqualityOperator | `n !== undefined` → `n === undefined` |
| 60 | 無涵蓋 | CallExpression | `path.push(n);` → `;` |
| 60 | 無涵蓋 | BlockStatement | `{ at.set(n, path.length); path.push(n); n = parents.get(n); }` → `{}` |
| 61 | 無涵蓋 | ConditionalExpression | `n !== null` → `true` |
| 61 | 無涵蓋 | EqualityOperator | `n !== null` → `n === null` |
| 61 | 無涵蓋 | ConditionalExpression | `n !== null && n !== undefined` → `true` |
| 61 | 無涵蓋 | LogicalOperator | `n !== null && n !== undefined` → `n !== null \|\| n !== undefined` |
| 61 | 無涵蓋 | ConditionalExpression | `n !== null && n !== undefined && at.has(n)` → `true` |
| 61 | 無涵蓋 | ConditionalExpression | `n !== null && n !== undefined && at.has(n)` → `false` |
| 61 | 無涵蓋 | LogicalOperator | `n !== null && n !== undefined && at.has(n)` → `n !== null && n !== undefined \|\| at.has(n)` |
| 61 | 無涵蓋 | ConditionalExpression | `n !== undefined` → `true` |
| 61 | 無涵蓋 | EqualityOperator | `n !== undefined` → `n === undefined` |
| 61 | 無涵蓋 | CallExpression | `out.add(m);` → `;` |
| 61 | 無涵蓋 | MethodExpression | `path.slice(at.get(n))` → `path` |
| 62 | 無涵蓋 | CallExpression | `done.add(m);` → `;` |
| 71 | 無涵蓋 | BlockStatement | `{ const out = new Map<string, string \| null>(); const of = (id: string): string \| null => { const hit = out.get(id); if …` → `{}` |
| 73 | 無涵蓋 | BlockStatement | `{ const hit = out.get(id); if (hit !== undefined \|\| out.has(id)) return hit ?? null; const path: string[] = []; let n: s…` → `{}` |
| 75 | 無涵蓋 | ConditionalExpression | `hit !== undefined` → `false` |
| 75 | 無涵蓋 | EqualityOperator | `hit !== undefined` → `hit === undefined` |
| 75 | 無涵蓋 | ConditionalExpression | `hit !== undefined \|\| out.has(id)` → `true` |
| 75 | 無涵蓋 | ConditionalExpression | `hit !== undefined \|\| out.has(id)` → `false` |
| 75 | 無涵蓋 | LogicalOperator | `hit !== undefined \|\| out.has(id)` → `hit !== undefined && out.has(id)` |
| 75 | 無涵蓋 | LogicalOperator | `hit ?? null` → `hit && null` |
| 76 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 78 | 無涵蓋 | ConditionalExpression | `for (;;) { if (out.has(n)) break; path.push(n); const p = parents.get(n) ?? null; if (p === null \|\| rows.get(p)?.tag \|\| …` → `for (; false;) { if (out.has(n)) break; path.push(n); const p = parents.get(n) ?? null; if (p === null \|\| rows.get(p)?.tag \|\| path.length > rows.size) break; n = p; } // the top of the path (or the first note already known) decides for every note on it` |
| 78 | 無涵蓋 | BlockStatement | `{ if (out.has(n)) break; path.push(n); const p = parents.get(n) ?? null; if (p === null \|\| rows.get(p)?.tag \|\| path.leng…` → `{}` |
| 79 | 無涵蓋 | ConditionalExpression | `out.has(n)` → `true` |
| 79 | 無涵蓋 | ConditionalExpression | `out.has(n)` → `false` |
| 80 | 無涵蓋 | CallExpression | `path.push(n);` → `;` |
| 81 | 無涵蓋 | LogicalOperator | `parents.get(n) ?? null` → `parents.get(n) && null` |
| 82 | 無涵蓋 | ConditionalExpression | `p === null` → `false` |
| 82 | 無涵蓋 | EqualityOperator | `p === null` → `p !== null` |
| 82 | 無涵蓋 | ConditionalExpression | `p === null \|\| rows.get(p)?.tag` → `false` |
| 82 | 無涵蓋 | LogicalOperator | `p === null \|\| rows.get(p)?.tag` → `p === null && rows.get(p)?.tag` |
| 82 | 無涵蓋 | ConditionalExpression | `p === null \|\| rows.get(p)?.tag \|\| path.length > rows.size` → `true` |
| 82 | 無涵蓋 | ConditionalExpression | `p === null \|\| rows.get(p)?.tag \|\| path.length > rows.size` → `false` |
| 82 | 無涵蓋 | LogicalOperator | `p === null \|\| rows.get(p)?.tag \|\| path.length > rows.size` → `(p === null \|\| rows.get(p)?.tag) && path.length > rows.size` |
| 82 | 無涵蓋 | ConditionalExpression | `path.length > rows.size` → `false` |
| 82 | 無涵蓋 | EqualityOperator | `path.length > rows.size` → `path.length >= rows.size` |
| 82 | 無涵蓋 | EqualityOperator | `path.length > rows.size` → `path.length <= rows.size` |
| 82 | 無涵蓋 | OptionalChaining | `rows.get(p)?.tag` → `rows.get(p).tag` |
| 86 | 無涵蓋 | ArithmeticOperator | `path.length - 1` → `path.length + 1` |
| 87 | 無涵蓋 | ConditionalExpression | `n !== last` → `true` |
| 87 | 無涵蓋 | EqualityOperator | `n !== last` → `n === last` |
| 87 | 無涵蓋 | ConditionalExpression | `out.has(n) && n !== last` → `true` |
| 87 | 無涵蓋 | ConditionalExpression | `out.has(n) && n !== last` → `false` |
| 87 | 無涵蓋 | LogicalOperator | `out.has(n) && n !== last` → `out.has(n) \|\| n !== last` |
| 87 | 無涵蓋 | LogicalOperator | `rows.get(last)!.written ?? fallback` → `rows.get(last)!.written && fallback` |
| 88 | 無涵蓋 | CallExpression | `out.set(m, rows.get(m)!.tag ? null : top);` → `;` |
| 91 | 無涵蓋 | ArrayDeclaration | `[...rows.keys()]` → `[]` |
| 91 | 無涵蓋 | MethodExpression | `[...rows.keys()].sort()` → `[...rows.keys()]` |
| 91 | 無涵蓋 | CallExpression | `of(id);` → `;` |

## `packages/backend/src/spine/stampedMerge/rules/trash.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 11 | 存活 | EqualityOperator | `a.note + a.to + a.kind < b.note + b.to + b.kind` → `a.note + a.to + a.kind <= b.note + b.to + b.kind` |
| 19 | 存活 | ConditionalExpression | `e.author === null` → `false` |
| 41 | 存活 | EqualityOperator | `a.id < b.id` → `a.id <= b.id` |
| 44 | 存活 | ArrayDeclaration | `[n.id]` → `[]` |
| 45 | 存活 | ConditionalExpression | `n.parent === null` → `false` |
| 46 | 存活 | ConditionalExpression | `p.parent === null` → `false` |
| 50 | 存活 | ConditionalExpression | `n.placed && !hadSeen(p.deleted, n.placed)` → `true` |
| 54 | 存活 | MethodExpression | `notices.sort(byNote)` → `notices` |
| 66 | 存活 | ConditionalExpression | `w.stamp.author === null` → `false` |
| 69 | 存活 | ArrowFunction | `(a, b) => (a.field < b.field ? -1 : 1)` → `() => undefined` |
| 69 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 69 | 存活 | ConditionalExpression | `a.field < b.field` → `true` |
| 69 | 存活 | EqualityOperator | `a.field < b.field` → `a.field <= b.field` |
| 69 | 存活 | ConditionalExpression | `a.field < b.field` → `false` |
| 69 | 存活 | EqualityOperator | `a.field < b.field` → `a.field >= b.field` |
| 69 | 存活 | MethodExpression | `fields.sort((a, b) => (a.field < b.field ? -1 : 1))` → `fields` |
| 71 | 存活 | EqualityOperator | `a.row + a.to < b.row + b.to` → `a.row + a.to <= b.row + b.to` |
| 82 | 無涵蓋 | BlockStatement | `{ const hanging: Hanging[] = [], notices: Notice[] = []; for (const r of [...rows].sort((a, b) => (a.table + a.row + a.o…` → `{}` |
| 83 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 83 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 84 | 無涵蓋 | ArrowFunction | `(a, b) => (a.table + a.row + a.on < b.table + b.row + b.on ? -1 : 1)` → `() => undefined` |
| 84 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 84 | 無涵蓋 | ArrayDeclaration | `[...rows]` → `[]` |
| 84 | 無涵蓋 | MethodExpression | `[...rows].sort((a, b) => (a.table + a.row + a.on < b.table + b.row + b.on ? -1 : 1))` → `[...rows]` |
| 84 | 無涵蓋 | ArithmeticOperator | `a.table + a.row` → `a.table - a.row` |
| 84 | 無涵蓋 | ArithmeticOperator | `a.table + a.row + a.on` → `a.table + a.row - a.on` |
| 84 | 無涵蓋 | ConditionalExpression | `a.table + a.row + a.on < b.table + b.row + b.on` → `true` |
| 84 | 無涵蓋 | ConditionalExpression | `a.table + a.row + a.on < b.table + b.row + b.on` → `false` |
| 84 | 無涵蓋 | EqualityOperator | `a.table + a.row + a.on < b.table + b.row + b.on` → `a.table + a.row + a.on <= b.table + b.row + b.on` |
| 84 | 無涵蓋 | EqualityOperator | `a.table + a.row + a.on < b.table + b.row + b.on` → `a.table + a.row + a.on >= b.table + b.row + b.on` |
| 84 | 無涵蓋 | ArithmeticOperator | `b.table + b.row` → `b.table - b.row` |
| 84 | 無涵蓋 | ArithmeticOperator | `b.table + b.row + b.on` → `b.table + b.row - b.on` |
| 84 | 無涵蓋 | BlockStatement | `{ const d = deleted.get(r.on); if (!d \|\| hadSeen(d, r.created)) continue; hanging.push({ table: r.table, row: r.row, on:…` → `{}` |
| 86 | 無涵蓋 | BooleanLiteral | `!d` → `d` |
| 86 | 無涵蓋 | ConditionalExpression | `!d \|\| hadSeen(d, r.created)` → `true` |
| 86 | 無涵蓋 | ConditionalExpression | `!d \|\| hadSeen(d, r.created)` → `false` |
| 86 | 無涵蓋 | LogicalOperator | `!d \|\| hadSeen(d, r.created)` → `!d && hadSeen(d, r.created)` |
| 87 | 無涵蓋 | ObjectLiteral | `{ table: r.table, row: r.row, on: r.on }` → `{}` |
| 88 | 無涵蓋 | StringLiteral | `"created-under-deleted-parent"` → `""` |
| 88 | 無涵蓋 | ConditionalExpression | `r.created.author !== d.stamp.author` → `true` |
| 88 | 無涵蓋 | EqualityOperator | `r.created.author !== d.stamp.author` → `r.created.author === d.stamp.author` |
| 88 | 無涵蓋 | ConditionalExpression | `r.created.author !== null` → `true` |
| 88 | 無涵蓋 | EqualityOperator | `r.created.author !== null` → `r.created.author === null` |
| 88 | 無涵蓋 | ConditionalExpression | `r.created.author !== null && r.created.author !== d.stamp.author` → `true` |
| 88 | 無涵蓋 | ConditionalExpression | `r.created.author !== null && r.created.author !== d.stamp.author` → `false` |
| 88 | 無涵蓋 | LogicalOperator | `r.created.author !== null && r.created.author !== d.stamp.author` → `r.created.author !== null \|\| r.created.author !== d.stamp.author` |
| 88 | 無涵蓋 | ObjectLiteral | `{ to: r.created.author, note: r.on, kind: "created-under-deleted-parent" }` → `{}` |
| 90 | 無涵蓋 | MethodExpression | `notices.sort(byNote)` → `notices` |
| 90 | 無涵蓋 | ObjectLiteral | `{ hanging, notices: notices.sort(byNote) }` → `{}` |

## `packages/backend/src/spine/stampedMerge/store.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 34 | 存活 | ConditionalExpression | `typeof v === "object"` → `true` |
| 34 | 存活 | ConditionalExpression | `v !== null` → `true` |
| 34 | 存活 | ConditionalExpression | `v !== null && typeof v === "object"` → `true` |
| 34 | 存活 | LogicalOperator | `v !== null && typeof v === "object"` → `v !== null \|\| typeof v === "object"` |
| 34 | 存活 | ConditionalExpression | `v !== null && typeof v === "object" && !Array.isArray(v)` → `true` |
| 34 | 存活 | LogicalOperator | `v !== null && typeof v === "object" && !Array.isArray(v)` → `v !== null && typeof v === "object" \|\| !Array.isArray(v)` |
| 39 | 存活 | LogicalOperator | `!h.deleted && isFields(h.value)` → `!h.deleted \|\| isFields(h.value)` |
| 39 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 46 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 48 | 存活 | UnaryOperator | `-1` → `+1` |
| 48 | 存活 | LogicalOperator | `s && typeof s === "object"` → `s \|\| typeof s === "object"` |
| 48 | 存活 | ConditionalExpression | `typeof n === "number"` → `true` |
| 48 | 存活 | ConditionalExpression | `typeof s === "object"` → `true` |
| 60 | 存活 | ConditionalExpression | `Object.keys(seen).length === 0` → `false` |
| 61 | 存活 | ConditionalExpression | `c.stamp.origin === GENESIS_STAMP_ORIGIN` → `false` |
| 80 | 存活 | ConditionalExpression | `!index` → `true` |
| 83 | 存活 | CallExpression | `indexes.set(store, index);` → `;` |
| 90 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 91 | 存活 | LogicalOperator | `!h.deleted && isFields(h.value)` → `!h.deleted \|\| isFields(h.value)` |
| 91 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 93 | 存活 | MethodExpression | `[...names].sort()` → `[...names]` |
| 110 | 存活 | EqualityOperator | `x.table + SEP + x.row < y.table + SEP + y.row` → `x.table + SEP + x.row <= y.table + SEP + y.row` |
| 132 | 存活 | ArrowFunction | `(c) => rejectReason(c)` → `() => undefined` |
| 132 | 存活 | ArrowFunction | `(r) => r !== null` → `() => undefined` |
| 132 | 存活 | ConditionalExpression | `r !== null` → `true` |
| 132 | 存活 | ConditionalExpression | `r !== null` → `false` |
| 132 | 存活 | EqualityOperator | `r !== null` → `r === null` |
| 142 | 存活 | ArrowFunction | `(x, y) => (x.table + SEP + x.row < y.table + SEP + y.row ? -1 : 1)` → `() => undefined` |
| 142 | 存活 | UnaryOperator | `-1` → `+1` |
| 142 | 存活 | MethodExpression | `[...touched.values()].sort((x, y) => (x.table + SEP + x.row < y.table + SEP + y.row ? -1 : 1))` → `[...touched.values()]` |
| 142 | 存活 | ArithmeticOperator | `x.table + SEP` → `x.table - SEP` |
| 142 | 存活 | ArithmeticOperator | `x.table + SEP + x.row` → `x.table + SEP - x.row` |
| 142 | 存活 | ConditionalExpression | `x.table + SEP + x.row < y.table + SEP + y.row` → `true` |
| 142 | 存活 | ConditionalExpression | `x.table + SEP + x.row < y.table + SEP + y.row` → `false` |
| 142 | 存活 | EqualityOperator | `x.table + SEP + x.row < y.table + SEP + y.row` → `x.table + SEP + x.row <= y.table + SEP + y.row` |
| 142 | 存活 | EqualityOperator | `x.table + SEP + x.row < y.table + SEP + y.row` → `x.table + SEP + x.row >= y.table + SEP + y.row` |
| 142 | 存活 | ArithmeticOperator | `y.table + SEP` → `y.table - SEP` |
| 142 | 存活 | ArithmeticOperator | `y.table + SEP + y.row` → `y.table + SEP - y.row` |
| 143 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 148 | 存活 | StringLiteral | `"same"` → `""` |
| 148 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 148 | 存活 | ConditionalExpression | `i && mstar` → `true` |
| 148 | 存活 | ConditionalExpression | `i && mstar` → `false` |
| 148 | 存活 | LogicalOperator | `i && mstar` → `i \|\| mstar` |
| 148 | 存活 | ConditionalExpression | `r.outcome !== "same"` → `false` |
| 148 | 存活 | EqualityOperator | `r.outcome !== "same"` → `r.outcome === "same"` |
| 148 | 存活 | ConditionalExpression | `r.outcome !== "same" \|\| r.write` → `true` |
| 148 | 存活 | ConditionalExpression | `r.outcome !== "same" \|\| r.write` → `false` |
| 148 | 存活 | LogicalOperator | `r.outcome !== "same" \|\| r.write` → `r.outcome !== "same" && r.write` |
| 148 | 存活 | BlockStatement | `{ const r = describeUnitChange(l, mstar, i); if (r.outcome !== "same" \|\| r.write) events.push({ address: starAddress, re…` → `{}` |
| 149 | 存活 | MethodExpression | `[...new Set([...fieldsOf(local, table, row), ...fieldsOf(admitted, table, row)])].sort()` → `[...new Set([...fieldsOf(local, table, row), ...fieldsOf(admitted, table, row)])]` |
| 156 | 存活 | ConditionalExpression | `!after` → `true` |
| 157 | 存活 | ArrayDeclaration | `[...(admitted.get(addressKey(address)) ?? []), ...derived(i, f)]` → `[]` |
| 158 | 存活 | StringLiteral | `"same"` → `""` |
| 158 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 158 | 存活 | ConditionalExpression | `r.outcome !== "same"` → `false` |
| 158 | 存活 | EqualityOperator | `r.outcome !== "same"` → `r.outcome === "same"` |
| 158 | 存活 | ConditionalExpression | `r.outcome !== "same" \|\| r.write` → `false` |
| 158 | 存活 | ConditionalExpression | `r.outcome !== "same" \|\| r.write` → `true` |
| 158 | 存活 | LogicalOperator | `r.outcome !== "same" \|\| r.write` → `r.outcome !== "same" && r.write` |
| 170 | 存活 | StringLiteral | `"person"` → `""` |
| 182 | 存活 | StringLiteral | `"person"` → `""` |
| 189 | 存活 | ConditionalExpression | `meta === undefined` → `false` |
| 189 | 存活 | BooleanLiteral | `true` → `false` |
| 196 | 存活 | ConditionalExpression | `!f.startsWith("key:")` → `false` |
| 196 | 存活 | StringLiteral | `"key:"` → `""` |
| 203 | 存活 | StringLiteral | `"\n"` → `""` |
| 203 | 存活 | ArrowFunction | `([k, u]) => '${k}=${canonical(u)}'` → `() => undefined` |
| 203 | 存活 | StringLiteral | `'${k}=${canonical(u)}'` → `''` |
| 203 | 存活 | EqualityOperator | `x < y` → `x <= y` |
| 203 | 存活 | EqualityOperator | `x < y` → `x >= y` |
| 208 | 存活 | UnaryOperator | `-1` → `+1` |
| 208 | 存活 | UnaryOperator | `-1` → `+1` |
| 208 | 存活 | MethodExpression | `Math.max(seen[o] ?? -1, n)` → `Math.min(seen[o] ?? -1, n)` |
| 209 | 存活 | ObjectLiteral | `{ table, row, field: STAR }` → `{}` |

## `packages/backend/src/spine/stampedMerge/unit.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 48 | 存活 | StringLiteral | `"null"` → `""` |
| 49 | 存活 | StringLiteral | `","` → `""` |
| 49 | 存活 | ConditionalExpression | `Array.isArray(v)` → `false` |
| 51 | 存活 | MethodExpression | `Object.keys(o).sort().filter((k) => o[k] !== undefined)` → `Object.keys(o).sort()` |
| 51 | 存活 | ConditionalExpression | `o[k] !== undefined` → `true` |
| 53 | 存活 | StringLiteral | `"\u0000tombstone"` → `""` |
| 53 | 存活 | StringLiteral | `"\u0000valueless"` → `""` |
| 60 | 存活 | ArrowFunction | `({ value: _v, valueless: _n, ...rest }: Cell) => canonical(rest)` → `() => undefined` |
| 61 | 存活 | ConditionalExpression | `bare(a) === bare(b)` → `true` |
| 70 | 無涵蓋 | StringLiteral | `"\u0000tombstone"` → `""` |
| 70 | 存活 | StringLiteral | `"string"` → `""` |
| 70 | 無涵蓋 | StringLiteral | `'j:${canonical(c.value)}'` → `''` |
| 70 | 存活 | ConditionalExpression | `typeof c.value === "string"` → `true` |
| 70 | 存活 | ConditionalExpression | `typeof c.value === "string"` → `false` |
| 70 | 存活 | EqualityOperator | `typeof c.value === "string"` → `typeof c.value !== "string"` |
| 79 | 存活 | ConditionalExpression | `isGenesis(a)` → `false` |
| 88 | 存活 | UnaryOperator | `-1` → `+1` |
| 89 | 存活 | UnaryOperator | `-1` → `+1` |
| 91 | 存活 | ArrowFunction | `([a], [b]) => (a < b ? -1 : 1)` → `() => undefined` |
| 91 | 存活 | UnaryOperator | `-1` → `+1` |
| 91 | 存活 | MethodExpression | `Object.entries(saw).sort(([a], [b]) => (a < b ? -1 : 1))` → `Object.entries(saw)` |
| 91 | 存活 | ConditionalExpression | `a < b` → `true` |
| 91 | 存活 | EqualityOperator | `a < b` → `a <= b` |
| 91 | 存活 | ConditionalExpression | `a < b` → `false` |
| 91 | 存活 | EqualityOperator | `a < b` → `a >= b` |
| 103 | 存活 | StringLiteral | `"clock-ahead"` → `""` |
| 111 | 無涵蓋 | StringLiteral | `"malformed"` → `""` |
| 111 | 存活 | ConditionalExpression | `c.deleted && c.value !== null` → `false` |
| 113 | 存活 | ConditionalExpression | `c.saw[s.origin] !== undefined` → `true` |
| 118 | 存活 | EqualityOperator | `cellText(a) < cellText(b)` → `cellText(a) <= cellText(b)` |
| 118 | 存活 | EqualityOperator | `cellText(a) < cellText(b)` → `cellText(a) >= cellText(b)` |
| 126 | 存活 | ConditionalExpression | `o !== c` → `true` |
| 151 | 存活 | ConditionalExpression | `c !== win` → `true` |
| 155 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 155 | 存活 | StringLiteral | `"\n"` → `""` |
| 168 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 168 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 175 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 176 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 176 | 存活 | BooleanLiteral | `true` → `false` |
| 185 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 186 | 存活 | StringLiteral | `"took"` → `""` |
| 186 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 186 | 存活 | BooleanLiteral | `true` → `false` |
| 188 | 存活 | MethodExpression | `conflictsOf(after).filter((c) => !wasConflict.has(cellKey(c)))` → `conflictsOf(after)` |
| 193 | 存活 | MethodExpression | `incoming.every((c) => held.has(cellKey(c)))` → `incoming.some(c => held.has(cellKey(c)))` |
| 205 | 存活 | StringLiteral | `"person"` → `""` |
| 208 | 存活 | ConditionalExpression | `change.meta === undefined` → `false` |

## `packages/markdown/src/childOrder.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 13 | 存活 | ConditionalExpression | `a.order_key \|\| b.order_key` → `false` |
| 13 | 存活 | LogicalOperator | `a.order_key \|\| b.order_key` → `a.order_key && b.order_key` |
| 13 | 無涵蓋 | BlockStatement | `{ if (!a.order_key \|\| !b.order_key) return a.order_key ? -1 : 1; return compareOrdered(a, b); }` → `{}` |
| 14 | 無涵蓋 | BooleanLiteral | `!a.order_key` → `a.order_key` |
| 14 | 無涵蓋 | ConditionalExpression | `!a.order_key \|\| !b.order_key` → `true` |
| 14 | 無涵蓋 | ConditionalExpression | `!a.order_key \|\| !b.order_key` → `false` |
| 14 | 無涵蓋 | LogicalOperator | `!a.order_key \|\| !b.order_key` → `!a.order_key && !b.order_key` |
| 14 | 無涵蓋 | BooleanLiteral | `!b.order_key` → `b.order_key` |
| 14 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 19 | 存活 | LogicalOperator | `!a.created_at \|\| !b.created_at` → `!a.created_at && !b.created_at` |
| 21 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 21 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 21 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 21 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 21 | 存活 | EqualityOperator | `(a.id ?? "") < (b.id ?? "")` → `(a.id ?? "") <= (b.id ?? "")` |
| 21 | 存活 | ConditionalExpression | `(a.id ?? "") > (b.id ?? "")` → `true` |
| 21 | 存活 | ConditionalExpression | `(a.id ?? "") > (b.id ?? "")` → `false` |
| 21 | 存活 | EqualityOperator | `(a.id ?? "") > (b.id ?? "")` → `(a.id ?? "") >= (b.id ?? "")` |
| 21 | 存活 | EqualityOperator | `(a.id ?? "") > (b.id ?? "")` → `(a.id ?? "") <= (b.id ?? "")` |
| 21 | 存活 | LogicalOperator | `a.id ?? ""` → `a.id && ""` |
| 21 | 存活 | LogicalOperator | `b.id ?? ""` → `b.id && ""` |
| 32 | 無涵蓋 | BlockStatement | `{ return a.localeCompare(b, "zh-Hant"); }` → `{}` |
| 33 | 無涵蓋 | StringLiteral | `"zh-Hant"` → `""` |
| 38 | 無涵蓋 | BlockStatement | `{ return a < b ? -1 : a > b ? 1 : 0; }` → `{}` |
| 39 | 無涵蓋 | UnaryOperator | `-1` → `+1` |
| 39 | 無涵蓋 | ConditionalExpression | `a < b` → `true` |
| 39 | 無涵蓋 | ConditionalExpression | `a < b` → `false` |
| 39 | 無涵蓋 | EqualityOperator | `a < b` → `a <= b` |
| 39 | 無涵蓋 | EqualityOperator | `a < b` → `a >= b` |
| 39 | 無涵蓋 | ConditionalExpression | `a > b` → `true` |
| 39 | 無涵蓋 | ConditionalExpression | `a > b` → `false` |
| 39 | 無涵蓋 | EqualityOperator | `a > b` → `a >= b` |
| 39 | 無涵蓋 | EqualityOperator | `a > b` → `a <= b` |

## `packages/markdown/src/jsonMerge.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 10 | 存活 | ConditionalExpression | `!raw` → `false` |
| 14 | 存活 | BlockStatement | `{ return null; }` → `{}` |
| 24 | 存活 | LogicalOperator | `isJsonRecord(a) && isJsonRecord(b)` → `isJsonRecord(a) \|\| isJsonRecord(b)` |
| 25 | 存活 | MethodExpression | `Object.keys(a).filter((k) => a[k] !== undefined)` → `Object.keys(a)` |
| 25 | 存活 | ConditionalExpression | `a[k] !== undefined` → `true` |
| 26 | 存活 | MethodExpression | `Object.keys(b).filter((k) => b[k] !== undefined)` → `Object.keys(b)` |
| 26 | 存活 | ConditionalExpression | `b[k] !== undefined` → `true` |
| 26 | 存活 | BooleanLiteral | `false` → `true` |
| 26 | 存活 | ConditionalExpression | `keys.length !== Object.keys(b).filter((k) => b[k] !== undefined).length` → `false` |
| 39 | 存活 | ConditionalExpression | `isJsonRecord(item) && typeof item.id === "string"` → `true` |
| 39 | 存活 | LogicalOperator | `isJsonRecord(item) && typeof item.id === "string"` → `isJsonRecord(item) \|\| typeof item.id === "string"` |
| 39 | 存活 | MethodExpression | `items.filter((item) => isJsonRecord(item) && typeof item.id === "string")` → `items` |
| 39 | 存活 | ConditionalExpression | `typeof item.id === "string"` → `true` |
| 49 | 存活 | ConditionalExpression | `was !== undefined` → `true` |
| 51 | 存活 | ConditionalExpression | `was !== undefined` → `true` |
| 89 | 存活 | MethodExpression | `[...keys].sort()` → `[...keys]` |
| 91 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 91 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 91 | 存活 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 106 | 無涵蓋 | ArrayDeclaration | `[]` → `["Stryker was here"]` |
| 106 | 存活 | OptionalChaining | `pages[pageKey]?.[listKey]` → `pages[pageKey][listKey]` |
| 107 | 存活 | ConditionalExpression | `item.id === id` → `true` |
| 107 | 存活 | OptionalChaining | `theirs.pages[pageKey]?.[listKey]` → `theirs.pages[pageKey][listKey]` |
| 108 | 存活 | ConditionalExpression | `item.id === id` → `true` |
| 109 | 存活 | ConditionalExpression | `at < 0` → `false` |
| 109 | 無涵蓋 | CallExpression | `items.push(other);` → `;` |
| 109 | 無涵蓋 | ConditionalExpression | `other` → `true` |
| 109 | 無涵蓋 | ConditionalExpression | `other` → `false` |
| 109 | 無涵蓋 | BlockStatement | `{ if (other) items.push(other); }` → `{}` |
| 110 | 存活 | ConditionalExpression | `other` → `true` |
| 111 | 無涵蓋 | CallExpression | `items.splice(at, 1);` → `;` |

## `packages/markdown/src/orderKey.ts`

| 行 | 狀態 | 變異器 | 原程式 → 變異後 |
| ---: | --- | --- | --- |
| 29 | 無涵蓋 | StringLiteral | `'${a} >= ${b}'` → `''` |
| 29 | 存活 | EqualityOperator | `a >= b` → `a > b` |
| 29 | 存活 | ConditionalExpression | `b !== null && a >= b` → `false` |
| 30 | 無涵蓋 | StringLiteral | `"order key part ends with 0"` → `""` |
| 30 | 存活 | ConditionalExpression | `a.endsWith("0") \|\| (b !== null && b.endsWith("0"))` → `false` |
| 30 | 存活 | LogicalOperator | `a.endsWith("0") \|\| (b !== null && b.endsWith("0"))` → `a.endsWith("0") && b !== null && b.endsWith("0")` |
| 30 | 存活 | ConditionalExpression | `b !== null && b.endsWith("0")` → `false` |
| 39 | 存活 | ConditionalExpression | `b !== null && b.length > 1` → `false` |
| 44 | 存活 | ConditionalExpression | `head <= "z"` → `true` |
| 44 | 存活 | EqualityOperator | `head <= "z"` → `head < "z"` |
| 45 | 存活 | StringLiteral | `"A"` → `""` |
| 45 | 存活 | ConditionalExpression | `head <= "Z"` → `true` |
| 45 | 存活 | ConditionalExpression | `head >= "A"` → `true` |
| 45 | 存活 | EqualityOperator | `head >= "A"` → `head > "A"` |
| 45 | 存活 | ConditionalExpression | `head >= "A" && head <= "Z"` → `true` |
| 45 | 存活 | LogicalOperator | `head >= "A" && head <= "Z"` → `head >= "A" \|\| head <= "Z"` |
| 46 | 無涵蓋 | StringLiteral | `'invalid order key head ${head}'` → `''` |
| 51 | 無涵蓋 | StringLiteral | `'invalid order key ${key}'` → `''` |
| 51 | 存活 | ConditionalExpression | `length > key.length` → `false` |
| 56 | 存活 | StringLiteral | `'invalid order key ${key}'` → `''` |
| 59 | 存活 | StringLiteral | `'invalid order key ${key}'` → `''` |
| 60 | 存活 | StringLiteral | `'invalid order key ${key}'` → `''` |
| 65 | 存活 | ConditionalExpression | `key.length === 0` → `false` |
| 65 | 存活 | EqualityOperator | `key.length > ORDER_KEY_MAX_LENGTH` → `key.length >= ORDER_KEY_MAX_LENGTH` |
| 65 | 存活 | ConditionalExpression | `key.length > ORDER_KEY_MAX_LENGTH` → `false` |
| 65 | 存活 | ConditionalExpression | `typeof key !== "string"` → `false` |
| 65 | 存活 | ConditionalExpression | `typeof key !== "string" \|\| key.length === 0` → `false` |
| 65 | 存活 | LogicalOperator | `typeof key !== "string" \|\| key.length === 0` → `typeof key !== "string" && key.length === 0` |
| 65 | 存活 | ConditionalExpression | `typeof key !== "string" \|\| key.length === 0 \|\| key.length > ORDER_KEY_MAX_LENGTH` → `false` |
| 65 | 存活 | LogicalOperator | `typeof key !== "string" \|\| key.length === 0 \|\| key.length > ORDER_KEY_MAX_LENGTH` → `(typeof key !== "string" \|\| key.length === 0) && key.length > ORDER_KEY_MAX_LENGTH` |
| 71 | 存活 | EqualityOperator | `key.length > ORDER_KEY_RESPACE_LENGTH` → `key.length >= ORDER_KEY_RESPACE_LENGTH` |
| 85 | 存活 | StringLiteral | `"z"` → `""` |
| 85 | 存活 | ConditionalExpression | `head === "z"` → `false` |
| 87 | 無涵蓋 | CallExpression | `digits.pop();` → `;` |
| 87 | 存活 | ConditionalExpression | `h > 97` → `true` |
| 87 | 存活 | EqualityOperator | `h > 97` → `h >= 97` |
| 97 | 存活 | EqualityOperator | `i >= 0` → `i > 0` |
| 104 | 存活 | StringLiteral | `"A"` → `""` |
| 104 | 存活 | ConditionalExpression | `head === "A"` → `false` |
| 106 | 無涵蓋 | CallExpression | `digits.pop();` → `;` |
| 106 | 存活 | ConditionalExpression | `h < 90` → `true` |
| 106 | 存活 | EqualityOperator | `h < 90` → `h <= 90` |
| 115 | 存活 | ConditionalExpression | `before !== null` → `false` |
| 115 | 存活 | CallExpression | `validate(before);` → `;` |
| 116 | 存活 | ConditionalExpression | `after !== null` → `false` |
| 116 | 存活 | CallExpression | `validate(after);` → `;` |
| 117 | 存活 | StringLiteral | `'${before} >= ${after}'` → `''` |
| 117 | 存活 | ConditionalExpression | `after !== null` → `true` |
| 117 | 存活 | ConditionalExpression | `before !== null` → `true` |
| 117 | 存活 | LogicalOperator | `before !== null && after !== null` → `before !== null \|\| after !== null` |
| 117 | 存活 | EqualityOperator | `before >= after` → `before > after` |
| 121 | 存活 | MethodExpression | `after.slice(integer.length)` → `after` |
| 122 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 122 | 無涵蓋 | ArithmeticOperator | `integer + midpoint("", fraction)` → `integer - midpoint("", fraction)` |
| 122 | 存活 | ConditionalExpression | `integer === SMALLEST_INTEGER` → `false` |
| 123 | 存活 | ConditionalExpression | `integer < after` → `false` |
| 125 | 無涵蓋 | StringLiteral | `"cannot decrement any more"` → `""` |
| 125 | 存活 | ConditionalExpression | `lower === null` → `false` |
| 130 | 存活 | MethodExpression | `before.slice(integer.length)` → `before` |
| 132 | 無涵蓋 | ArithmeticOperator | `integer + midpoint(fraction, null)` → `integer - midpoint(fraction, null)` |
| 132 | 存活 | ConditionalExpression | `next === null` → `false` |
| 140 | 無涵蓋 | StringLiteral | `"cannot increment any more"` → `""` |
| 140 | 存活 | ConditionalExpression | `next === null` → `false` |
| 141 | 存活 | ConditionalExpression | `next < after` → `false` |
| 148 | 存活 | ConditionalExpression | `count === 1` → `false` |
| 149 | 存活 | ConditionalExpression | `after === null` → `true` |
| 149 | 存活 | ConditionalExpression | `after === null` → `false` |
| 149 | 存活 | EqualityOperator | `after === null` → `after !== null` |
| 149 | 存活 | BlockStatement | `{ let key = keyBetween(before, after); const keys = [key]; for (let i = 0; i < count - 1; i++) { key = keyBetween(key, a…` → `{}` |
| 155 | 存活 | ConditionalExpression | `before === null` → `true` |
| 155 | 存活 | ConditionalExpression | `before === null` → `false` |
| 155 | 存活 | EqualityOperator | `before === null` → `before !== null` |
| 155 | 存活 | BlockStatement | `{ let key = keyBetween(before, after); const keys = [key]; for (let i = 0; i < count - 1; i++) { key = keyBetween(before…` → `{}` |
| 171 | 存活 | EqualityOperator | `rank < count` → `rank <= count` |
| 178 | 存活 | AssignmentOperator | `rank -= 62` → `rank += 62` |
| 180 | 存活 | ArithmeticOperator | `62 * 62` → `62 / 62` |
| 180 | 存活 | AssignmentOperator | `rank -= 62 * 62` → `rank += 62 * 62` |
| 181 | 存活 | ConditionalExpression | `rank < 62 ** 3` → `true` |
| 181 | 存活 | EqualityOperator | `rank < 62 ** 3` → `rank <= 62 ** 3` |
| 182 | 無涵蓋 | StringLiteral | `"too many siblings for an even order key"` → `""` |
| 191 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 191 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 192 | 存活 | ConditionalExpression | `keyA !== keyB` → `false` |
| 192 | 存活 | EqualityOperator | `keyA < keyB` → `keyA <= keyB` |
| 193 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 193 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 193 | 存活 | LogicalOperator | `a.order_stamp ?? ""` → `a.order_stamp && ""` |
| 194 | 存活 | ConditionalExpression | `stampA < stampB` → `true` |
| 194 | 存活 | EqualityOperator | `stampA < stampB` → `stampA <= stampB` |
| 195 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 195 | 無涵蓋 | StringLiteral | `""` → `"Stryker was here!"` |
| 195 | 存活 | LogicalOperator | `a.id ?? ""` → `a.id && ""` |
| 196 | 存活 | ConditionalExpression | `idA < idB` → `true` |
| 196 | 存活 | EqualityOperator | `idA < idB` → `idA <= idB` |
| 196 | 無涵蓋 | ConditionalExpression | `idA > idB` → `true` |
| 196 | 無涵蓋 | ConditionalExpression | `idA > idB` → `false` |
| 196 | 無涵蓋 | EqualityOperator | `idA > idB` → `idA >= idB` |
| 196 | 無涵蓋 | EqualityOperator | `idA > idB` → `idA <= idB` |
