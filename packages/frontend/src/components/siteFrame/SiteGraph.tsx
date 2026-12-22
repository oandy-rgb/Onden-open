// A static directed graph. Each branch goes to a real article, so native
// navigation, keyboard focus and the offline copy all use the same paths.
import { graphPath } from "../../lib/siteStatic";
import type { PublishedNode } from "../templates";
import { Link } from "../ui";
import { articleLinks, notePath, pathIfAmbiguous, type SiteData } from "./siteModel";
import type { BoxContext } from "./SiteWidgets";
import "./siteGraph.css";

type GraphProps = Pick<BoxContext, "t"> & { data: SiteData };

/** The folders a note sits in, when another note has its title: two `DupName` are told apart here as in every other list. */
function PathHint({ note, nodes }: { note: PublishedNode; nodes: readonly PublishedNode[] }) {
  const path = pathIfAmbiguous(note, nodes);
  return path ? <span className="s-path">{path}</span> : null;
}

function Branches({ data, notes, label }: { data: SiteData; notes: readonly PublishedNode[]; label: string }) {
  return (
    <ul className="s-branches" aria-label={label}>
      {notes.map(note => (
        <li key={note.id}><Link href={notePath(data.nodes, note.slug)}>{note.title}</Link><PathHint note={note} nodes={data.nodes} /></li>
      ))}
    </ul>
  );
}

export function Connections({ data, node, t }: GraphProps & { node: PublishedNode }) {
  const { incoming, outgoing } = articleLinks(data, node);
  if (!incoming.length && !outgoing.length) return null;
  return (
    <details className="s-neighbors" data-pagefind-ignore="">
      <summary>{t("connections")}</summary>
      <nav aria-label={t("connections")}>
        <strong className="s-hub">{node.title}</strong>
        <div className="s-directions">
          {incoming.length > 0 && <div className="s-incoming">
            <strong>{t("backlinks")}</strong>
            <Branches data={data} notes={incoming} label={t("backlinks")} />
          </div>}
          {outgoing.length > 0 && <div className="s-outgoing">
            <strong>{t("linksTo")}</strong>
            <Branches data={data} notes={outgoing} label={t("linksTo")} />
          </div>}
        </div>
        <Link className="s-whole-graph" href={graphPath}>{t("siteGraph")}</Link>
      </nav>
    </details>
  );
}

export function SiteGraph({ data, t }: GraphProps) {
  return (
    <div className="s-recent s-graph" data-frame="graph" data-pagefind-ignore="">
      <h1 className="s-recent__title">{t("siteGraph")}</h1>
      {!data.nodes.length && <p>{t("noArticles")}</p>}
      {data.nodes.map(node => {
        const { outgoing } = articleLinks(data, node);
        return (
          <div key={node.id} className="s-graph-row">
            <Link className="s-hub" href={notePath(data.nodes, node.slug)}>{node.title}</Link><PathHint note={node} nodes={data.nodes} />
            {outgoing.length > 0 && <Branches data={data} notes={outgoing} label={t("linksTo")} />}
          </div>
        );
      })}
    </div>
  );
}
