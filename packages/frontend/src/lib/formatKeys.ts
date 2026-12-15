// The formatting chords, apart from lib/editorFormat: lib/shortcuts.ts (boot code) reserves them, and editorFormat
// pulls in CodeMirror, which must stay in the lazily loaded editor chunk. No imports here.

/** The formatting keys every Markdown editor binds (MarkdownEditor and the
 *  board's CardNode), as CodeMirror key names → the INLINE_WRAPS mark
 *  (lib/editorFormat) they toggle. lib/shortcuts.ts RESERVED_CHORDS reserves the same chords. */
export const FORMAT_KEYS = [
  { key: "Mod-b", label: "Bold" },
  { key: "Mod-i", label: "Italic" },
  { key: "Mod-u", label: "Underline" },
] as const;
