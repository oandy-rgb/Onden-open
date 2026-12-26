// B1：區塊是從畫面文字算出來的。合併（model.ts 的 apply）不呼叫這裡；只有畫面動作、衝突單位、引用落點用。
// 這是模型用的小解析器，不是 Markdown：只認得規則文件列的那幾種。

export type Kind = "heading" | "para" | "item" | "quote" | "code" | "picture" | "table" | "blank";
export interface Block { kind: Kind; from: number; to: number } // 行號，含頭含尾

const indent = (l: string) => l.length - l.trimStart().length;
const kindOf = (l: string): Kind => {
  if (l.trim() === "") return "blank";
  if (l.startsWith("```")) return "code";
  if (/^#{1,6} /.test(l)) return "heading";
  if (/^\s*- /.test(l)) return "item";
  if (l.startsWith(">")) return "quote";
  if (l.startsWith("|")) return "table";
  if (/^!\[[^\]]*\](\([^)]*\))?$/.test(l)) return "picture";
  return "para";
};

export function blocksOf(lines: readonly string[]): Block[] {
  const out: Block[] = [];
  for (let i = 0; i < lines.length; ) {
    const kind = kindOf(lines[i]!);
    let to = i;
    if (kind === "code") {
      to = i + 1;
      while (to < lines.length && !lines[to]!.startsWith("```")) to++;
      to = Math.min(to, lines.length - 1);
    } else if (kind === "item") {
      while (to + 1 < lines.length && lines[to + 1]!.trim() !== "" && indent(lines[to + 1]!) > indent(lines[i]!)) to++;
    } else if (kind === "table" || kind === "quote" || kind === "para") {
      while (to + 1 < lines.length && kindOf(lines[to + 1]!) === kind) to++;
    }
    out.push({ kind, from: i, to });
    i = to + 1;
  }
  return out;
}
