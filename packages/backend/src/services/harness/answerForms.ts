// What Onden can draw, and when each form helps. Added to every built-in instruction whose answer is
// drawn as Markdown (builtinSkills.ts), not to text skills: their output replaces the person's text.
// The frontend's answer surface (AiAnswer) draws all of these; a form added here must be drawn there.
//
// The ```explainer text is added only where the workspace has the `explainers` module on (the block is plain code
// otherwise), and not to a slide outline (slides show the source). Its words are those of the frontend's
// lib/explainer/prelude.ts, and frontend test/explainerPrompt.test.ts runs the example and compares the two.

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

const EXPLAINER_FORM =
  "\n- only when changing numbers or watching steps move aids understanding (else text, a table or steps): " +
  "a ```explainer block, small JavaScript drawn when the reader presses Run and again on each control change. " +
  "No network, DOM or HTML. Words: slider(name, min, max, start, step), button(name) (times pressed), " +
  "choice(name, [options]) (picked string), play(name, frames) (frame from 0), canvas(width, height), " +
  "rect(x, y, w, h, style), circle(x, y, r, style), line(x1, y1, x2, y2, style), path([[x, y], …], style), " +
  "label(x, y, text, style), say(text), table(rows). style is an object, never a string: { stroke: \"muted\" }; " +
  "fill and stroke take ink, muted, accent, red, green, yellow, blue or none. Two controls with one name are an error.\n" +
  "```explainer\nconst n = slider(\"n\", 1, 10, 3);\ncanvas(200, 40);\n" +
  "for (let i = 0; i < n; i++) rect(10 + i * 18, 10, 14, 14, { fill: \"accent\" });\nsay(\"n = \" + n);\n```";

/** The forms an answer may use in a workspace, with or without interactive explainers. */
export const answerForms = (explainers: boolean): string => (explainers ? ANSWER_FORMS + EXPLAINER_FORM : ANSWER_FORMS);
