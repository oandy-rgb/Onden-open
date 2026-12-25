// A diagram, steps or explainer block of an AI's answer that has not been closed yet (the answer is still arriving, or the model
// stopped mid-block) is shown as code: drawn early it would be a syntax error or a half figure that flashes and jumps, or a Run button on half a program.

import { STEPS_LANG, fenceScanner, openingFenceInfo } from "@onden/markdown";

const DRAWN: readonly string[] = ["mermaid", STEPS_LANG, "explainer"];

/** `markdown` with an unclosed mermaid, steps or explainer block relabelled as plain text; otherwise unchanged. */
export function unclosedFiguresAsCode(markdown: string): string {
  // Markdown ends a line with CRLF too; a `\r` left on a line would keep its fence from being read.
  const lines = markdown.split(/\r\n?|\n/);
  const next = fenceScanner({ container: true, endsWithContainer: true });
  let open: number | null = null;
  lines.forEach((line, i) => {
    const kind = next(line);
    if (kind === "open") open = i;
    else if (kind === "close") open = null;
  });
  if (open === null) return markdown;
  const line = lines[open]!;
  const info = openingFenceInfo(line, { container: true }) ?? "";
  // The language as the renderer takes it from the class name: `explainer.v1` is drawn as an explainer.
  if (!DRAWN.includes(/^[\w-]*/.exec(info.trim())![0])) return markdown;
  lines[open] = `${line.slice(0, line.length - info.length)}text`;
  return lines.join("\n");
}
