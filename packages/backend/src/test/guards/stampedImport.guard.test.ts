// The stamped snapshot import is the one entry that writes rows together with the stamps they came with, with the stamp triggers
// standing aside (spine/stampedImport.ts, spine/stamps.ts standAsideForImport; migration 204). It is a counted exception to "writes go
// through mutate": it must not become a general write path. This lists who may call it. A new caller has to be added here on purpose,
// with the reason, and the person who adds it answers "who is the operator, and what stops it from writing into a workspace in use?".
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}
const rel = (f: string) => relative(SRC, f).split("\\").join("/");
const importersOf = (pattern: RegExp) => sourceFiles(SRC).filter((f) => pattern.test(readFileSync(f, "utf8"))).map(rel).sort();

// ratchet:list STAMPED_IMPORT_CALLERS
const MAY_IMPORT_THE_ENTRY: Record<string, string> = {
  "services/stampedJoin.ts": "the service a route calls: starts a join, applies pages, compares digests, finishes or abandons",
  "services/peerExchange.ts": "the exchange between the owner's own nodes: a pulled or pushed bundle is taken in segments through receiveChangeBundle (own-node-transport proposal, row 9 and its finish)",
  "services/peerAdmission.ts": "pairing: the owner's confirmation admits the paired device as a sender (admitSyncNode)",
};
// ratchet:list STAND_ASIDE_CALLERS
const MAY_STAND_ASIDE: Record<string, string> = {
  "spine/stampedImport.ts": "the entry itself: the triggers stand aside only inside applyStampedPage, in the transaction that writes one page",
  "spine/stamps.ts": "where it is defined",
};
// ratchet:list STAMPED_JOIN_SERVICE_CALLERS
const MAY_CALL_THE_SERVICE: Record<string, string> = {
  "services/stampedSnapshotStream.ts": "the owner-only wire form: the snapshot stream out, and the upload into an empty workspace",
  "server.ts": "the node's start-up and a five-minute timer go on with a change bundle left in the inbox (startResumingReceivedChangeBundles): the operator is this node, going on with a bundle it already checked and planned, as the inbox's system job; it reaches no join",
  "browser/peerNode.ts": "the browser version, while it is one of the owner's devices, starts the same job (startResumingReceivedChangeBundles): a tab closed while taking a bundle in segments leaves it in the inbox, and nothing else goes on with it (browserPeerInbox.guard.test.ts). Owner's decision 2026-12-13, https://github.com/oandy-rgb/Onden/pull/2631#issuecomment-7668952261; it reaches no join",
};
// ratchet:list STAMPED_SNAPSHOT_ROUTES
const MAY_CALL_THE_STREAM: Record<string, string> = {
  "routes/stampedSnapshot.ts": "the two owner-only routes: a thin call each; and the readiness answer while a join runs, which app.ts mounts before the session is resolved (readinessBeforeSession)",
  "services/peerAdmission.ts": "the centre hands a paired device that has not joined yet the owner's snapshot, through the same stream with its own gate (the device's join, not a ticket)",
  "services/peerJoin.ts": "the desktop app takes its centre's snapshot into its own empty database (the same import as a snapshot file) and asks whether it can (snapshotReadiness)",
};

/** An import of the stream service by its path, from any folder: `../services/stampedSnapshotStream.js` from a route, `./stampedSnapshotStream.js` from
 *  another service (a pattern that asked for `services/` in the path did not see the second). */
const IMPORTS_THE_STREAM = /["'](?:\.\.?\/)+(?:services\/)?stampedSnapshotStream\.js["']/;

describe("the stamped snapshot import has a short list of callers", () => {
  it("only the join service imports the import entry", () => {
    const found = importersOf(/spine\/stampedImport\.js|\.\/stampedImport\.js/);
    expect(found.filter((f) => !(f in MAY_IMPORT_THE_ENTRY) && f !== "spine/stampedImport.ts"), "call services/stampedJoin.ts instead").toEqual([]);
  });

  it("only the entry itself makes the stamp triggers stand aside", () => {
    const found = importersOf(/\bstandAsideForImport\b/);
    expect(found.filter((f) => !(f in MAY_STAND_ASIDE))).toEqual([]);
  });

  it("only the files listed call the stream service", () => {
    const found = importersOf(IMPORTS_THE_STREAM);
    expect(found.filter((f) => !(f in MAY_CALL_THE_STREAM))).toEqual([]);
  });

  it("negative control: the stream pattern sees an import from a route and from a service beside it, and not a file that only names the module", () => {
    expect(IMPORTS_THE_STREAM.test(`import { exportSnapshotStream } from "../services/stampedSnapshotStream.js";`)).toBe(true);
    expect(IMPORTS_THE_STREAM.test(`import { importSnapshotStream } from "./stampedSnapshotStream.js";`)).toBe(true);
    expect(/services\/stampedSnapshotStream\.js/.test(`import { importSnapshotStream } from "./stampedSnapshotStream.js";`)).toBe(false); // what the earlier pattern missed
    expect(IMPORTS_THE_STREAM.test(`const x = await import('../stampedSnapshotStream.js');`)).toBe(true);
    expect(IMPORTS_THE_STREAM.test(`// the wire form (services/stampedSnapshotStream.ts)`)).toBe(false);
    expect(IMPORTS_THE_STREAM.test(`import { y } from "./stampedSnapshotStreamExtra.js";`)).toBe(false);
    // the files found today are the ones listed, the two services among them (the old pattern found only the route)
    expect(importersOf(IMPORTS_THE_STREAM)).toEqual(Object.keys(MAY_CALL_THE_STREAM).sort());
  });

  it("only the stream service calls the join service", () => {
    const found = importersOf(/services\/stampedJoin\.js|\.\/stampedJoin\.js/);
    expect(found.filter((f) => !(f in MAY_CALL_THE_SERVICE))).toEqual([]);
  });

  it("the lists name only files that still do it", () => {
    for (const [list, pattern] of [[MAY_IMPORT_THE_ENTRY, /spine\/stampedImport\.js/], [MAY_STAND_ASIDE, /\bstandAsideForImport\b/], [MAY_CALL_THE_SERVICE, /stampedJoin\.js/], [MAY_CALL_THE_STREAM, IMPORTS_THE_STREAM]] as const) {
      const stale = Object.keys(list).filter((f) => !pattern.test(readFileSync(join(SRC, f), "utf8")));
      expect(stale, "remove the entry from the list").toEqual([]);
    }
  });
});
