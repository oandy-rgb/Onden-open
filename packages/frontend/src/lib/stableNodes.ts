import type { Node } from "@xyflow/react";

type Cached = { deps: readonly unknown[]; node: Node };

/**
 * Derive the nodes React Flow draws from the board's nodes, keeping the previous object for a node whose inputs
 * (`deps`, compared one by one with Object.is) did not change. React Flow hands a node's `data` to its component
 * as props, so a fresh object per node on every selection would re-render every card.
 * `cache` is the previous pass's result; it is rebuilt here so deleted nodes drop out.
 */
export function reuseNodeObjects(cache: Map<string, Cached>, nodes: readonly Node[],
  derive: (node: Node) => { deps: readonly unknown[]; make: () => Node }): Node[] {
  const next = new Map<string, Cached>();
  const out = nodes.map(source => {
    const { deps, make } = derive(source);
    const before = cache.get(source.id);
    const hit = before && before.deps.length === deps.length && before.deps.every((d, i) => Object.is(d, deps[i]));
    const entry = hit ? before : { deps, node: make() };
    next.set(source.id, entry);
    return entry.node;
  });
  cache.clear();
  for (const [id, entry] of next) cache.set(id, entry);
  return out;
}
