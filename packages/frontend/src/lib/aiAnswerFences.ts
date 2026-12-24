// A diagram or steps block of an AI's answer that has not been closed yet (the answer is still arriving, or the model
// stopped mid-block) is shown as code: drawn early it would be a syntax error or a half figure that flashes and jumps.

import { STEPS_LANG, fenceScanner, openingFenceInfo, fenceInfoWord } from "@onden/markdown";

const DRAWN: readonly string[] = ["mermaid", STEPS_LANG];

/** `markdown` with an unclosed mermaid or steps block relabelled as plain text; otherwise unchanged. */
export function unclosedFiguresAsCode(markdown: string): string {
  // Markdown ends a line with CRLF too; a `\r` left on a line would keep its fence from being read.
  const lines = markdown.split(/\r\n?|\n/);
  const next = fenceScanner({ container: true });
  let open: number | null = null;
  lines.forEach((line, i) => {
    const kind = next(line);
    if (kind === "open") open = i;
    else if (kind === "close") open = null;
  });
  if (open === null) return markdown;
  const line = lines[open]!;
  const info = openingFenceInfo(line, { container: true }) ?? "";
  if (!DRAWN.includes(fenceInfoWord(info))) return markdown;
  lines[open] = `${line.slice(0, line.length - info.length)}text`;
  return lines.join("\n");
}
