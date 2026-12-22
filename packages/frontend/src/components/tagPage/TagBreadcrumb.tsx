import { useState } from "react";
import SidebarTagTree from "../SidebarTagTree";
import type { Tag } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { Popover, Pressable, usePopover } from "../ui";

/** 全部標籤 › its parents › this tag, only for a tag that has parents (alone
 *  it would repeat the title). 全部標籤 opens the tag list (the phone's 標籤
 *  tab, the desktop sidebar's tags). `ancestors` is the parent chain, top first. */
export default function TagBreadcrumb({ tagName, ancestors, onOpenNode, onOpenTagsOverview }: {
  tagName: string; ancestors: Tag[]; onOpenNode?: (id: string) => void; onOpenTagsOverview?: () => void;
}) {
  const t = useT();
  if (ancestors.length === 0) return null;
  return (
    <nav className="tag-page-crumbs" aria-label={t("Breadcrumb")}>
      {onOpenTagsOverview
        ? <Pressable type="button" onClick={onOpenTagsOverview}>{t("All tags")}</Pressable>
        : <FloatingTags onOpenNode={onOpenNode} />}
      {ancestors.map((other) => (
        <span key={other.id}> › <Pressable type="button" onClick={() => onOpenNode?.(other.id)}>{other.name}</Pressable></span>
      ))}
      <span aria-current="page"> › {tagName}</span>
    </nav>
  );
}

// A full page or two narrow panes leave no space for the shared sidebar.
// Borrow its tree only while the picker is open and keep navigation local.
function FloatingTags({ onOpenNode }: { onOpenNode?: (id: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const pop = usePopover<HTMLButtonElement>({ open, onClose: () => setOpen(false), placement: "bottom-start" });
  const label = t("All tags");
  return (
    <>
      <Pressable type="button" ref={pop.anchor} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => setOpen(v => !v)}>{label}</Pressable>
      {open && (
        <Popover popover={pop} label={label} className="tag-page-picker">
          <SidebarTagTree rename={{ nodeId, setNodeId, draft, setDraft }}
            nav={{ openTag: id => { pop.close(); onOpenNode?.(id); } }} />
        </Popover>
      )}
    </>
  );
}
