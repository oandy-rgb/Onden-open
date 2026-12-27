/** `text` as a pattern that matches it literally: what goes into `new RegExp` when the words are someone's own (a selection, an AI operator's name). */
export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
