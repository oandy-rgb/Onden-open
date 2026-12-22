// The renderer receives only public labels and destinations. No note bodies,
// workspace permissions, app state or edit handlers cross this boundary.
import type { ReactNode } from "react";
import { Link } from "../ui";

export type NoteLink = { id: string; title: string; href: string; current: boolean; onPath: boolean; children: NoteLink[] };

export function TreeList({ items, foldable }: { items: NoteLink[]; foldable: boolean }) {
  return (
    <ul>
      {items.map(({ id, title, href, current, onPath, children }) => {
        const subtree = children.length > 0 && <TreeList items={children} foldable={foldable} />;
        return (
          <li key={id}>
            <Link href={href} aria-current={current ? "page" : undefined}>{title}</Link>
            {foldable && subtree ? (
              <details open={onPath} data-branch={id}>
                <summary aria-label={title} />
                {subtree}
              </details>
            ) : subtree}
          </li>
        );
      })}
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
