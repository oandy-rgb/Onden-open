// What Onden can draw, and when each form helps. Added to every built-in instruction whose answer is
// drawn as Markdown (builtinSkills.ts), not to text skills: their output replaces the person's text.
// The frontend's answer surface (AiAnswer) draws all of these; a form added here must be drawn there.

export const ANSWER_FORMS =
  "Your Markdown is drawn, so use the form that explains best (a picture that replaces a paragraph is concise); " +
  "plain words when a sentence or two says it. Keep citations and [[links]] outside diagrams and code.\n" +
  "- a process or how things relate: a ```mermaid diagram (quote a label that holds punctuation: A[\"f(x)\"])\n" +
  "- an algorithm or anything that changes step by step: a steps block the reader pages through, with an outer fence of " +
  "FOUR backticks and one `## ` heading per step:\n" +
  "````steps\n## Start\n```py\ntotal = 0\n```\n## Add 3\n```py\ntotal = 3\n```\n````\n" +
  "- several items compared on several points: a table\n" +
  "- a formula: $…$ in a sentence, $$ on lines of their own around a larger one\n" +
  "- a warning or the one key point: a callout, `> [!warning]` or `> [!tip]`\n" +
  "- code: a fenced block with its language";
