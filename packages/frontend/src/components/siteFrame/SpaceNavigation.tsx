// The renderer receives only public labels and destinations. No note bodies,
// workspace permissions, app state or edit handlers cross this boundary.
import type { ReactNode } from "react";
import { Link } from "../ui";

export type NoteLink = { id: string; title: string; href: string; children: NoteLink[] };

export function TreeList({ items, activeId }: { items: NoteLink[]; activeId: string }) {
  return (
    <ul>
      {items.map(({ id, title, href, children }) => (
        <li key={id}>
          <Link href={href} aria-current={id === activeId ? "page" : undefined}>{title}</Link>
          {children.length > 0 ? <TreeList items={children} activeId={activeId} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** One list per column, even for a thousand-note download. On narrow screens
 * the native disclosure controls the adjacent list without client script. */
export function SpaceNavigation({ side, label, children }: { side: "notes" | "contents"; label: string; children: ReactNode }) {
  return (
    <aside className={`s-space-${side}`} data-pagefind-ignore="">
      <details className="s-space-fold" name="s-space-navigation"><summary aria-controls={`s-space-${side}`}>{label}</summary></details>
      <div className="s-space-panel" id={`s-space-${side}`}>
        <h2>{label}</h2>
        {children}
      </div>
    </aside>
  );
}
