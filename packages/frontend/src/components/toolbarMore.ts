import { createContext, type ReactNode } from "react";

/** What a page toolbar puts in its 「⋯」 menu because the bar has no place for it (InkToolbar decides what; PageMoreMenu
 *  draws it). `active`: the tool in hand is one of these, so the 「⋯」 button shows as chosen. */
export type ToolbarMoreItem = {
  id: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  /** A tool: whether it is the one in hand. Absent for an action. */
  checked?: boolean;
  /** The attribute a tool is found by (`data-ink-tool`). */
  dataAttr?: string;
};

export const ToolbarMoreContext = createContext<{ items: ToolbarMoreItem[]; active: boolean; /** 「⋯」 is being opened. */ onOpen?: () => void }>({ items: [], active: false });
