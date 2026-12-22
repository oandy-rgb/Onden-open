// 「預期失敗」的測試：已知的缺陷用 itFailsBecause 釘住，而不是裸的 `it.fails`。
//
// 裸的 `it.fails` 對「任何」失敗都算通過：測試因為別的原因壞掉（改名、少了一個 import、被別的斷言先擋下）
// 時它照樣綠，名稱裡說的那個缺陷其實沒被測到（mistakes.md 2026-11-17、2026-11-18）。
// 這裡要求失敗訊息符合 `reason`：
//   - fn 通過了          → 紅：缺陷已經修好，把它改成一般測試
//   - 以別的訊息失敗     → 紅：印出實際訊息，釘住的已不是名稱說的那個原因
//   - 以符合 reason 的訊息失敗 → 通過
// 用法：itFailsBecause(/expected 3 to be 2/)("名稱", () => { … })；也可接在條件後：
//   (flip ? it : itFailsBecause(/…/))("名稱", fn)
// 裸的 `it.fails` 由 scripts/lib/bareItFailsReporter.mjs 在每次 vitest 結束時計數，只准減少。
import { it } from "vitest";

const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** 失敗的訊息加上它的 cause 鏈：fast-check 把原本的斷言包在 "Property failed after N tests" 底下當 cause。 */
function failureText(error) {
  const parts = [];
  for (let e = error, depth = 0; e !== undefined && e !== null && depth < 5; e = e instanceof Error ? e.cause : undefined, depth++) parts.push(messageOf(e));
  // vitest prints a zero as "+0" (to tell it from "-0"); a reason written as \d+ means that zero too.
  return parts.join("\n").replace(/(?<![\w.])\+0(?![\w.])/g, "0");
}

/**
 * 執行 fn，只有「以符合 reason 的訊息失敗」才返回；其他情形 throw（讓外層測試變紅）。
 * @param {RegExp} reason
 * @param {() => unknown} fn
 */
export async function expectFailureBecause(reason, fn) {
  let failure;
  try {
    await fn();
  } catch (error) {
    failure = { error };
  }
  if (!failure) throw new Error("這個預期失敗已經修好：把它改成一般測試（itFailsBecause 改回 it）。");
  const actual = failureText(failure.error);
  if (!reason.test(actual)) {
    throw new Error(`預期失敗，但失敗的原因和釘住的不同。\n要的原因：${reason}\n實際訊息：${actual}`, { cause: failure.error });
  }
}

/**
 * @param {RegExp} reason 失敗訊息必須符合；寫成指名那個斷言的片段，不是 /./
 */
export function itFailsBecause(reason) {
  return (name, ...args) => {
    const at = args.findIndex((arg) => typeof arg === "function");
    if (at < 0) throw new TypeError("itFailsBecause 需要一個測試函式");
    const fn = args[at];
    args[at] = (...fnArgs) => expectFailureBecause(reason, () => fn(...fnArgs));
    return it(name, ...args);
  };
}
