import {
  ArrowDownFromLine, ArrowUpFromLine, Bold, Brackets, CalendarPlus, ClipboardCopy, Code, Hash, Heading1, Heading2, Heading3, Highlighter, History, Italic,
  Link, List, ListChecks, ListOrdered, Paperclip, Quote, Sparkles, SquareArrowDownLeft, SquareArrowOutUpRight, Strikethrough, Underline, type LucideIcon,
} from "lucide-react";

/** The icon of each toolbar button (ids: lib/toolbarLayout). A button has no words, so no two
 *  may look alike. One place, so the
 *  bars and Settings › 工具列 draw the same button the same way. */
export const TOOL_ICONS: Record<string, LucideIcon> = {
  tag: Hash,
  ai: Sparkles,
  wikilink: Brackets,
  insertFile: Paperclip,
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  bold: Bold,
  italic: Italic,
  strike: Strikethrough,
  underline: Underline,
  highlight: Highlighter,
  code: Code,
  link: Link,
  bullet: List,
  number: ListOrdered,
  task: ListChecks,
  quote: Quote,
  toChild: SquareArrowOutUpRight,
  copyLink: ClipboardCopy,
  history: History,
  convertTask: CalendarPlus,
  expand: SquareArrowDownLeft,
  moveUp: ArrowUpFromLine,
  moveDown: ArrowDownFromLine,
};
