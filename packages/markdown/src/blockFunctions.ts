// `{{name}}` is a FUNCTION written on a block (`{{task}}`, `{{複習}}`), apart from `{topic}` which is a tag
// (block-anchors-2026-11-01.md §0.5). Only the names here are functions; any other `{{…}}` is ordinary text. A function
// is never a tag: parsers give it in its own field, so tag creation, renaming and chips never see it. What a program
// writes is the English name (functionWord); a person may write either.

const BLOCK_FUNCTION_NAMES = { task: ["task", "任務"], review: ["review", "複習"], skill: ["skill", "技能"], memory: ["memory", "記憶"] } as const;

export type BlockFunction = keyof typeof BLOCK_FUNCTION_NAMES;

/** The names that write each function, the English fixed one first. */
export const blockFunctionNames = (fn: BlockFunction): readonly string[] => BLOCK_FUNCTION_NAMES[fn];

/** The function a name writes (any case, spaces around it ignored), or null: not a function. */
export function blockFunctionNamed(name: string): BlockFunction | null {
  const wanted = name.trim().toLowerCase();
  for (const [fn, names] of Object.entries(BLOCK_FUNCTION_NAMES)) if ((names as readonly string[]).includes(wanted)) return fn as BlockFunction;
  return null;
}

/** The functions an AI's own write may not add, take away or change the text under without a person (they decide what
 *  an AI is told: a skill's instructions, what it remembers). */
export const AI_READ_FUNCTIONS = ["skill", "memory"] as const satisfies readonly BlockFunction[];

/** How the app writes a function: `{{task}}`. */
export const functionWord = (fn: BlockFunction): string => `{{${fn}}}`;

/** The function `word` writes when it is a `{{name}}` as a whole, else null. */
export function functionOfWord(word: string): BlockFunction | null {
  return word.startsWith("{{") && word.endsWith("}}") ? blockFunctionNamed(word.slice(2, -2)) : null;
}
