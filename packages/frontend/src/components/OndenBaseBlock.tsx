// F3.4 — Bases embed via fenced code block.
//
//   ```onden-base
//   filters:
//     and: ['file.hasTag("project")']
//   views:
//     - type: cards
//       name: Projects
//   ```
//
// The server answers which notes the block lists (POST /api/query, the same
// entrance as OndenQueryBlock and the saved views), and the block asks again
// when something changes. Offline, and until the answer arrives, the YAML is
// evaluated in-browser over the notes this device holds; BaseRenderer draws
// either.
//
// `this` context propagation: when a markdown body that contains an
// onden-base block is rendered with a known host node, that node's id is
// passed in via the optional `thisNodeId` prop. The eval layer (F3.5)
// will substitute `this` references inside filter expressions.
//
// Future: extend remark wikilink to handle `![[name.base#view]]` — for
// now, embedding requires authoring the YAML inline (or pointing a view
// at a class-tag scope, which is the cleaner pattern anyway).

import type { ContentNode } from "../lib/api";
import type { EvalNode } from "../lib/basesEval";
import { useOnline } from "../lib/appStore";
import { ApiError } from "../lib/api";
import { writeErrors } from "../lib/data";
import { useT } from "../lib/i18n";
import { useBlockQuery } from "./useBlockQuery";
import BaseRenderer from "./views/BaseRenderer";
import { nodeIndexOf } from "../lib/nodeIndex";

type ServedRow = { id: string; title: string; attributes: Record<string, string | null> };

type Props = {
  source: string;
  nodes: ContentNode[];
  /** Host node id when this base is embedded inside another note's body. */
  thisNodeId?: string | null;
  onSelectNode?: (id: string) => void;
};

export default function OndenBaseBlock({ source, nodes, thisNodeId, onSelectNode }: Props) {
  // F3-fix H4: resolve `this` to the host node's title, which is what
  // file.hasLink(this) / file.hasTag(this) want per SKILL.md §"The `this`
  // Keyword". Title (not id) because Bases predicates take strings.
  const thisTitle = thisNodeId
    ? nodeIndexOf(nodes).get(thisNodeId)?.title
    : undefined;
  const t = useT();
  const online = useOnline();
  const { result, error } = useBlockQuery<ServedRow>(
    online ? JSON.stringify({ base: source, ...(thisTitle ? { this: thisTitle } : {}) }) : null,
    { everyPage: true },
  );
  // The one refusal the block's own reading cannot explain: say it, rather than quietly draw something else.
  if (error instanceof ApiError && error.code === "base_block_too_big") {
    return <div className="base-renderer-error">{writeErrors.requestMessage(error, t("query failed"))}</div>;
  }
  const served = result?.rows.map((r): EvalNode => ({
    id: r.id, title: r.title, markdown: "", node_type: "content",
    frontmatter: Object.fromEntries(Object.entries(r.attributes).filter(([, v]) => v !== null)),
  }));
  return <BaseRenderer source={source} nodes={nodes} thisTitle={thisTitle} onSelectNode={onSelectNode} served={served} />;
}
