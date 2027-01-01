// What the modules say about and offer for an open note (`noteFunctionRows`), the function catalog's rows, and the
// wording of both. None of it is in the first load: the info panel and the note's ⋯ ask for it together, here.
import { MODULES } from "./index";
import type { NoteFunctionRowsOf } from "./types";

type NoteFunctionFiles = {
  rowsOf: ReadonlyMap<string, NoteFunctionRowsOf>;
  catalogRows: typeof import("../components/functionCatalog").catalogRows;
};

let loaded: NoteFunctionFiles | null = null;

/** The files, when they are here already: whoever draws them then does so at once, with nothing growing afterwards. */
export const noteFunctionFiles = (): NoteFunctionFiles | null => loaded;

export async function loadNoteFunctionFiles(): Promise<NoteFunctionFiles> {
  const [rows, { catalogRows }] = await Promise.all([
    Promise.all(MODULES.map(async ({ id, noteFunctionRows }) => [id, (await noteFunctionRows?.())?.default] as const)),
    import("../components/functionCatalog"),
    import("../components/infoFunctions"),
  ]);
  return loaded ??= { rowsOf: new Map(rows.flatMap(([id, of]) => (of ? [[id, of] as const] : []))), catalogRows };
}
