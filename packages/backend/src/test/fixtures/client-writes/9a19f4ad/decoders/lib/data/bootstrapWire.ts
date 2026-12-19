// @ts-nocheck
// Snapshot of src/lib/data/bootstrapWire.ts as released (npm run capture:client-writes); not type-checked here.
// Decoder for the compact bootstrap (`X-Onden-Bootstrap: lean2`), the one
// place in the app that knows the format. The encoder is backend
// services/sync/bootstrapWire.ts; what it leaves out and this puts back
// (version, null columns, defaults, dictionary columns) is defined once in
// @onden/markdown syncProtocol.ts and read by both. decodeBootstrapWire returns
// the lean shape the app already handles — full node objects with workspace
// id, nulls, defaults and tag/actor lists restored, and flat `attributes`
// rows — so syncEngine.fetchBootstrap carries on with attrs_omitted as before.

import type { Bootstrap } from "../api";
import {
  BOOTSTRAP_WIRE_VERSION, WIRE_DICT_LISTS, WIRE_DICT_SCALARS, WIRE_NODE_DEFAULTS, WIRE_NODE_NULLABLE,
} from "@onden/markdown/contract";

/** Sent by fetchBootstrap as `X-Onden-Bootstrap`. An older server does not know
 *  it and answers in the lean-less shape, which decodeBootstrapWire passes through. */
export { BOOTSTRAP_HEADER_VALUE } from "@onden/markdown/contract";

type WireBootstrap = Omit<Bootstrap, "nodes" | "attributes"> & {
  wire?: number;
  dict?: string[];
  nodes: Array<Record<string, unknown>>;
  attributes?: Array<Record<string, unknown>>;
  attribute_groups?: Array<[number, Array<[number, string, number | null, 0 | 1 | null, number | null]>]>;
};

/** The payload is cut short or corrupt (a proxy's error body that carries `wire`, a truncated cache entry). */
export class BootstrapFormatError extends Error {
  constructor(reason: string) {
    super(`Malformed bootstrap: ${reason}`);
    this.name = "BootstrapFormatError";
  }
}

/** `data` as the server sent it → the bootstrap the app uses. A payload that
 *  is not compact (no `wire`) is returned as it is. */
export function decodeBootstrapWire(data: Bootstrap): Bootstrap {
  if (data === null || typeof data !== "object") throw new BootstrapFormatError("not an object");
  const wire = data as unknown as WireBootstrap;
  if (wire.wire === undefined) return data;
  if (wire.wire !== BOOTSTRAP_WIRE_VERSION) throw new Error(`Unsupported bootstrap format ${String(wire.wire)}`);
  if (!Array.isArray(wire.dict)) throw new BootstrapFormatError("no dictionary");
  if (!Array.isArray(wire.nodes)) throw new BootstrapFormatError("nodes is not a list");
  if (typeof data.workspace?.id !== "string") throw new BootstrapFormatError("no workspace");
  const dict = wire.dict;
  const str = (i: unknown): string => {
    const value = typeof i === "number" && Number.isInteger(i) ? dict[i] : undefined;
    if (typeof value !== "string") throw new BootstrapFormatError("dictionary index out of range");
    return value;
  };
  const list = (v: unknown): string[] => (Array.isArray(v) ? (v as number[]).map(str) : []);
  const workspaceId = data.workspace.id;

  const nodes = wire.nodes.map((n) => {
    if (n === null || typeof n !== "object" || typeof n.id !== "string") throw new BootstrapFormatError("node without an id");
    const node: Record<string, unknown> = {
      workspace_id: workspaceId, ...WIRE_NODE_DEFAULTS,
      ...n,
    };
    for (const key of WIRE_NODE_NULLABLE) if (node[key] === undefined) node[key] = null;
    for (const key of WIRE_DICT_SCALARS) if (typeof node[key] === "number") node[key] = str(node[key]);
    for (const key of WIRE_DICT_LISTS) node[key] = list(node[key]);
    return node;
  });

  const attributes: Array<Record<string, unknown>> = [];
  if (wire.attribute_groups !== undefined && !Array.isArray(wire.attribute_groups)) throw new BootstrapFormatError("attribute groups is not a list");
  for (const [at, rows] of wire.attribute_groups ?? []) {
    if (!Array.isArray(rows)) throw new BootstrapFormatError("attribute group without rows");
    const node_id = nodes[at]?.id;
    if (node_id === undefined) throw new BootstrapFormatError("attribute group names a missing node");
    for (const [key, value, type, inheritable, source] of rows) {
      attributes.push({
        node_id, key: str(key), value,
        value_type: type === null ? null : str(type),
        is_inheritable: inheritable === null ? null : inheritable === 1,
        source: source === null ? null : str(source),
      });
    }
  }
  attributes.push(...(wire.attributes ?? []));

  const { wire: _wire, dict: _dict, attribute_groups: _groups, ...rest } = wire;
  return { ...rest, nodes, attributes } as unknown as Bootstrap;
}
