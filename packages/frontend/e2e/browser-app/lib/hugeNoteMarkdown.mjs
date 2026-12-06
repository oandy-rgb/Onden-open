// 超大筆記的測試資料（issue #2391），e2e 的 ../hugeNoteTyping.mjs 和單元測試 src/test/hugeNoteKeystroke.test.tsx 共用。
// 只產生文字、不載入 playwright，所以單元測試的環境不必裝瀏覽器工具。程式產生的，不是任何人的真筆記。

/** A note the shape of the owner's bookmark list: one `[title](https://www.youtube.com/watch?v=…)` per line, blank lines between,
 *  a heading now and then, one very long line. Deterministic (a small LCG), so every run types into the same text. */
export function hugeNoteMarkdown({ links = 6400, seed = 7 } = {}) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const zh = ["演算法", "資料結構", "作業系統", "計算機網路", "編譯器", "機器學習", "線性代數", "離散數學", "期末複習", "完整教學", "入門", "實作", "重點整理", "考古題", "直播回放"];
  const en = ["Lecture", "Tutorial", "Deep Dive", "Crash Course", "Explained", "Live Coding", "Part", "Full Course", "Interview Prep", "Rust", "Kubernetes", "React", "CUDA", "Linux"];
  const id = () => Array.from({ length: 11 }, () => pick("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".split(""))).join("");
  const lines = [];
  for (let i = 0; i < links; i++) {
    if (i % 400 === 0) lines.push(`## 書籤 ${i / 400 + 1}`, "");
    const title = `${pick(zh)} ${pick(en)} ${Math.floor(rnd() * 100)}｜${pick(zh)}${pick(zh)} ${pick(en)} ${pick(en)}`;
    lines.push(`[${title}](https://www.youtube.com/watch?v=${id()})`, "");
    if (i === 3000) lines.push(`${"很長的一行說明 with mixed English words ".repeat(24)}`, "");
  }
  // The caret goes at the end of the last line: on a link, as in the report.
  while (lines.at(-1) === "") lines.pop();
  return lines.join("\n");
}
