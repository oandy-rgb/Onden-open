// Property: the compact bootstrap ("lean2") loses nothing. Any lean node and
// attribute rows, encoded by the server (services/sync/bootstrapWire.ts), sent
// as JSON and decoded by the app (frontend lib/data/bootstrapWire.ts), come back
// equal to what went in.
//
// The nodes are generated from the contract (@onden/contract ServerNode): every
// lean column it names, null wherever it allows null, absent wherever it is optional; and every column the server's
// node select sends must be one the contract names.
// So a column the server starts sending as nullable, or a new default the
// encoder starts leaving out, fails here unless the shared definition in
// @onden/markdown syncProtocol.ts (which both sides read) covers it. The
// attribute columns are the server's own select list (attributeColumnsSql).
//
// A fresh seed every run (fast-check's default) unless PROPS_SEED is set; a
// failure prints the seed and the shrunk counterexample:
//   PROPS_SEED=<seed> npx vitest run src/test/properties/bootstrapWire.property.test.ts

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import type { z } from "zod";
import { ServerNode } from "@onden/contract";
import { encodeBootstrapNodes } from "../../services/sync/bootstrapWire.js";
import { attributeColumnsSql } from "../../services/syncProjection.js";
import { NODE_COLUMNS_WITHOUT_MARKDOWN, nodeRowColumnsSql } from "../../services/nodeRowProjection.js";
import { PROPS_RUNS, PROPS_SEED, fixedCase } from "../helpers/propsConfig.js";

// Runtime import keeps the backend build independent of the app's sources.
const decoderModule = new URL("../../../../frontend/src/lib/data/bootstrapWire.ts", import.meta.url).href;
const { decodeBootstrapWire } = await import(/* @vite-ignore */ decoderModule) as { decodeBootstrapWire: (data: unknown) => { nodes: Row[]; attributes: Row[] } };

type Row = Record<string, unknown>;
const WS = "11111111-1111-4111-8111-111111111111";

/** Bootstrap sends attributes separately. Only single-node reads and saves return body_version. */
const LEAN_NODE_COLUMNS = Object.keys(ServerNode.shape).filter((key) => key !== "attrs" && key !== "body_version");
const ATTRIBUTE_COLUMNS = attributeColumnsSql("a").split(",").map((c) => c.trim().replace(/^a\./, ""));
/** What the server's node select actually sends (a lean, slim bootstrap: no attrs map, body length instead of the
 *  body): its plain columns and every `AS name` it composes. */
const SERVER_NODE_COLUMNS = [
  ...NODE_COLUMNS_WITHOUT_MARKDOWN,
  ...[...nodeRowColumnsSql("n", { attrs: false, markdown: false }).matchAll(/\bAS\s+(\w+)/gi)].map((m) => m[1]),
];

/** Short strings, often one of the values the encoder treats specially. */
const text = fc.oneof(fc.constantFrom("", "manual", "content", "rss", "x"), fc.string({ maxLength: 6 }));
const json = fc.dictionary(fc.string({ maxLength: 4 }), fc.jsonValue({ maxDepth: 2 }), { maxKeys: 3 });

/** Values a column of this zod type may hold, read from the contract. */
function valuesOf(schema: z.ZodType): fc.Arbitrary<unknown> {
  const def = schema.def as { type: string; innerType?: z.ZodType; element?: z.ZodType; entries?: Record<string, string> };
  switch (def.type) {
    case "nullable": return fc.oneof(fc.constant(null), valuesOf(def.innerType!));
    case "optional": return fc.oneof(fc.constant(undefined), valuesOf(def.innerType!));
    case "string": return text;
    case "boolean": return fc.boolean();
    case "number": return fc.integer({ min: 0, max: 5 });
    case "enum": return fc.constantFrom(...Object.values(def.entries!));
    case "array": return fc.array(valuesOf(def.element!), { maxLength: 3 });
    case "object": case "record": return json;
    case "unknown": return fc.oneof(fc.constant(null), json);
    default: throw new Error(`no generator for a ${def.type} column: add one here`);
  }
}

const shape = ServerNode.shape as Record<string, z.ZodType>;
const node = fc.record(Object.fromEntries(LEAN_NODE_COLUMNS.map((key) => [key, valuesOf(shape[key])])))
  .map((row): Row => {
    const out: Row = { ...row, workspace_id: WS };
    for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
    return out;
  });

const nodesAndAttributes = fc.uniqueArray(node, { maxLength: 6, selector: (n) => n.id }).chain((nodes) => {
  const nodeId = nodes.length > 0
    ? fc.oneof(fc.constantFrom(...nodes.map((n) => n.id as string)), fc.constant("not-in-nodes"))
    : fc.constant("not-in-nodes");
  const attribute = fc.record({
    node_id: nodeId, key: text, value: text,
    value_type: fc.option(text, { nil: null }),
    is_inheritable: fc.option(fc.boolean(), { nil: null }),
    source: fc.option(text, { nil: null }),
  });
  return fc.tuple(fc.constant(nodes), fc.array(attribute, { maxLength: 8 }));
});

/** Through the encoder, JSON (what the network carries) and the decoder. */
function roundTrip(nodes: Row[], attributes: Row[], tamper: (wireNodes: Row[]) => void = () => {}) {
  const wire = encodeBootstrapNodes(WS, nodes, attributes);
  tamper(wire.nodes);
  return decodeBootstrapWire(JSON.parse(JSON.stringify({ workspace: { id: WS }, ...wire })));
}
const sent = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const byContent = (rows: Row[]) => rows.map((r) => JSON.stringify(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)))).sort();

describe("compact bootstrap: server encode → app decode is the lean shape", () => {
  it("the generator covers every column the server sends", () => {
    expect(ATTRIBUTE_COLUMNS).toEqual(["node_id", "key", "value", "value_type", "is_inheritable", "source"]);
    // A column the server selects but the contract does not name would never be generated here, so it is checked
    // against the select itself: add it to ServerNode (@onden/contract) and, when it can be null, to WIRE_NODE_NULLABLE.
    expect(SERVER_NODE_COLUMNS.filter((column) => !LEAN_NODE_COLUMNS.includes(column))).toEqual([]);
    expect(SERVER_NODE_COLUMNS).toContain("space_id");
    expect(SERVER_NODE_COLUMNS).not.toContain("body_version");
  });

  it("any nodes and attribute rows decode to what was encoded", () => {
    fc.assert(fc.property(nodesAndAttributes, ([nodes, attributes]) => {
      const decoded = roundTrip(nodes, attributes);
      expect(decoded.nodes).toEqual(sent(nodes));
      expect(byContent(decoded.attributes)).toEqual(byContent(sent(attributes)));
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  });

  it("would notice a column the encoder drops that the decoder does not put back", () => {
    // The check the property relies on: a node missing one column is not equal to it.
    const [nodes] = fc.sample(nodesAndAttributes.filter(([n]) => n.length > 0), { numRuns: 1, seed: fixedCase(1, "one non-empty node sample for the column-drop check") })[0];
    expect(roundTrip(nodes, [], (wire) => { for (const n of wire) delete n.slug; }).nodes).not.toEqual(sent(nodes));
  });
});
