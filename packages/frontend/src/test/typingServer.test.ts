// The fake servers' desk for recorded typing (helpers/typingServer.ts) keeps what the real one keeps (backend spine/typingMarks.ts): a mark
// never goes back. A desk that let it go back put a stored line into the note a second time, and random runs of the tabs took it for the app's.
import { expect, it } from "vitest";
import type { LiveEdit } from "@onden/markdown/replay";
import { TypingDesk } from "./helpers/typingServer";

it("a page that delivers another editor's words, and none of its own, leaves what was taken of it taken", async () => {
  const desk = new TypingDesk("start\n");
  let body = "start\n";
  const first: LiveEdit = { id: "ann:1", parents: [], ops: [[0, 0, "first\n"]] };
  const write = (text: string, base: string) => { if (body !== base) throw new Error(`merged from ${JSON.stringify(base)}`); body = text; desk.hold(text); };
  const take = (writer: string, markdown: string, base: string, heads: string[], edits: LiveEdit[]) =>
    desk.take(markdown, { writer, record: { base, heads, edits }, after: [], room: { epoch: "gone", version: 1 }, carry: true }, () => body, write);

  write("first\nstart\n", "start\n"); // the room stored ann's line
  desk.mark([{ writer: "ann", n: 1 }]);
  // ann's page joined again over the stored text: its record holds only bo's line
  const answer = await take("ann", "first\nbo\nstart\n", "first\nstart\n", ["ann:1"], [{ id: "bo:1", parents: ["ann:1"], ops: [[6, 0, "bo\n"]] }]);
  expect(answer.error).toBeUndefined();
  // cy's page still has ann's line in its record
  await take("cy", "first\nbo\nstart\ncy\n", "start\n", [], [
    first, { id: "bo:1", parents: ["ann:1"], ops: [[6, 0, "bo\n"]] }, { id: "cy:1", parents: ["bo:1"], ops: [[15, 0, "cy\n"]] },
  ]);
  expect(body).toBe("first\nbo\nstart\ncy\n");
});
