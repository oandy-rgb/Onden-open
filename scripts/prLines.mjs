// 寫在 PR 說明或 commit 訊息裡、一行一句的聲明（「文件不需要更新：<原因>」「公開前已看過：<原因>」「畫面不變：<原因>」…），只有這一份讀法。
// 規則：那一行以這個詞開頭（前面只准空白），冒號後同一行要有原因；「我覺得文件不需要更新：…」不算，只有詞沒有原因也不算。
// 使用者：scripts/check-md-links.mjs（docs:covered）、scripts/publishCheck.mjs、scripts/uiChangeLib.mjs。
// 只用 node 內建：public-push.sh 在沒有 npm ci 的地方也呼叫 publishCheck。

const lineOf = (phrase) => new RegExp(`^[ \\t]*${phrase}：[ \\t\\u3000]*(\\S.*)$`, "gm");

/** 每段文字裡每一行「<phrase>：<原因>」的原因，依出現順序。
 *   phraseReasons(["x\n畫面不變：只改測試的名字\n"], "畫面不變") → ["只改測試的名字"] */
export function phraseReasons(texts, phrase) {
  return texts.flatMap((t) => [...(t ?? "").replace(/\r/g, "").matchAll(lineOf(phrase))].map((m) => m[1].trim()));
}

/** 有沒有至少一行「<phrase>：<原因>」。 */
export const hasPhrase = (texts, phrase) => phraseReasons(texts, phrase).length > 0;
