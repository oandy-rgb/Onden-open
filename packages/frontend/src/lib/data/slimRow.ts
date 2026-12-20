// A slim row: a node from the slim bootstrap whose body stayed on the server. A file of its own with no imports, so
// every layer (lib/data, lib, hooks, modules) can ask it without pulling lib/data's read and write graph along.

/** True when a node row came from the slim bootstrap and its body is still on the server: markdown is empty but the
 *  server reported a non-empty body. Such a row's text must be read (reads.body, dataSync.hydrateNode) before it is
 *  shown, exported or written from. */
export function nodeNeedsBody(n: { markdown?: string; body_len?: number } | null | undefined): boolean {
  return !!n && (n.markdown ?? "") === "" && (n.body_len ?? 0) > 0;
}
