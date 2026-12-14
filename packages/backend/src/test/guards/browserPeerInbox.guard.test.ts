// A device takes a bundle from the owner's server in segments through the inbox (services/peerExchange.ts thisDevice → receiveChangeBundle, spine/stampedInbox.ts;
// transport batch 9 finish). A browser tab closed in the middle leaves half a bundle in the saved copy, and until something takes it whole every later exchange is
// refused (`peer_busy`): the browser version would be stuck for good unless it runs the job that goes on with the inbox (services/stampedJoin.ts
// startResumingReceivedChangeBundles, the job server.ts starts). That job reaches the join service, whose callers are a ratchet list
// (stampedImport.guard.test.ts STAMPED_JOIN_SERVICE_CALLERS); the owner decided on 2026-12-13 (PR #2631) that the browser version runs it. So this guard holds
// the wiring itself: the call in the code of browser/peerNode.ts startPeerNode, not a name in a comment, and not the browser's switch being off.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(join(SRC, file), "utf8");

/** A function's body in `file`, from its declaration up to the next top-level closing brace, with its comments taken out (a name in a comment is no call). */
function bodyOf(file: string, declaration: string): string {
  const text = read(file);
  const at = text.indexOf(declaration);
  expect(at, `${file}: "${declaration}" moved, point this guard at it`).toBeGreaterThan(0);
  return withoutComments(text.slice(at, text.indexOf("\n}\n", at)));
}
const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const STARTS_THE_RESUME = /\bstartResumingReceivedChangeBundles\(\)/;

describe("the browser version as a device and the inbox", () => {
  it("a device takes bundles through the inbox, and the browser version goes on with it when it is a device", () => {
    const throughInbox = /\breceiveChangeBundle\(/.test(bodyOf("services/peerExchange.ts", "export function thisDevice("));
    const browserGoesOn = STARTS_THE_RESUME.test(bodyOf("browser/peerNode.ts", "export function startPeerNode("));
    expect(!throughInbox || browserGoesOn,
      "the device takes bundles in segments: browser/peerNode.ts startPeerNode must start the job that goes on with the inbox (startResumingReceivedChangeBundles)").toBe(true);
  });

  it("the server and the desktop app start the same job", () => {
    expect(withoutComments(read("server.ts"))).toMatch(STARTS_THE_RESUME);
  });

  it("negative control: today's device take is the inbox one, and a name in a comment is not a call", () => {
    expect(bodyOf("services/peerExchange.ts", "export function thisDevice(")).not.toMatch(/\bapplyChangeBundle\(/);
    expect(STARTS_THE_RESUME.test(withoutComments("  // startResumingReceivedChangeBundles() runs here\n  startPeerSchedule(deps);"))).toBe(false);
    expect(STARTS_THE_RESUME.test(withoutComments("  /* startResumingReceivedChangeBundles() */\n  startResumingReceivedChangeBundles();"))).toBe(true);
  });
});
