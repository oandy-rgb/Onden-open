// Keeping the shown version on a device that joined by snapshot: it has no earlier event of the note's text, so the merge base the choice's event records
// (db.ts insertEvent) must be the text the choice replaced, or the other devices that receive the choice hold two versions again (needs-decision).
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { keepShownVersion, readNoteConflict, resolveNoteConflict } from "../services/noteConflicts.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { kindOn, loaded, on, savedFrom, mergeWorld } from "./helpers/noteMergeWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { admit, exchange, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { capture, fillFrom, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

describe.skipIf(!isTestDatabase())("keeping the shown version on a device that joined by snapshot", () => {
  it("the choice ends the conflict on the devices that receive it, and their later edits merge with it", async () => {
    const { peers, id } = await mergeWorld(open, 3);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "Opening paragraph.").replace("Fourth paragraph.", "Fourth paragraph. a0x"));
    await new Promise((r) => setTimeout(r, 10));
    await savedFrom(b, id, (t) => t.replace("First paragraph.", "First section."));
    await exchange(b, c); // C holds the newer head only
    await exchange(b, a);
    expect(await kindOn(a, id)).toBe("conflict");

    const node = await openNode("d");
    open.push(node);
    const world = { ws: a.ws, owner: a.owner, spaceA: a.space } as Pick<SourceWorld, "ws" | "owner"> & { spaceA: string };
    await fillFrom(node, world, await capture(a.node, world));
    const d = peerOf("D", node, world);
    for (const p of [a, b, c]) { await admit(p, d); await admit(d, p); }
    expect(await kindOn(d, id)).toBe("conflict");

    await on(d, () => keepShownVersion(d.owner, d.ws, id));
    await savedFrom(c, id, (t) => t.replace("Second paragraph.", "Second paragraph. c1x"));
    await exchange(c, d);
    await exchange(d, c);
    for (const p of [c, d]) {
      expect(await kindOn(p, id), p.name).toBe("merged");
      const text = await loaded(p, id);
      expect(text, p.name).toContain("a0x");
      expect(text, p.name).toContain("c1x");
    }
  }, 300_000);
});

describe.skipIf(!isTestDatabase())("keeping both after one device joined two lines and another copied one of them elsewhere", () => {
  const [run, water] = ["跑步三公里。", "喝水兩公升。"];
  const note = (...paragraphs: string[]) => `${paragraphs.join("\n\n")}\n`;
  const base = note("## 週一", run, water, "## 週三", "讀書");
  const joined = note("## 週一", `${run} ${water}`, "## 週三甲", "讀書");
  const copied = note("## 週一", run, water, "## 週三乙", "讀書", "## 週二", "游泳", water);

  const rewritten = (words: string) => note("## 週一", run, words, "## 週三乙", "讀書", "## 週二", "游泳", water);

  it.each([
    ["the copy is saved later", joined, copied], ["the joining is saved later", copied, joined],
    ["the original given other words, saved later", joined, rewritten("喝水三公升。")], ["the original given other words, saved first", rewritten("喝水三公升。"), joined],
    ["the original added to, saved later", joined, rewritten(`${water}記得帶水壺`)], ["the original added to, saved first", rewritten(`${water}記得帶水壺`), joined],
  ])("the copy stays where it was written: %s", async (_, first, later) => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, () => base);
    await exchange(a, b);
    await savedFrom(a, id, () => first);
    await new Promise((r) => setTimeout(r, 10));
    await savedFrom(b, id, () => later);
    await exchange(a, b);
    await exchange(b, a);
    await on(a, async () => {
      const { token } = await readNoteConflict(a.owner, a.ws, id);
      await resolveNoteConflict(a.owner, a.ws, id, { token, choice: "both" });
    });
    const got = (await loaded(a, id)).trimEnd().split("\n\n");
    expect(got.slice(got.indexOf("## 週二"))).toContain(water);
    expect(got.filter((p) => p === water)).toHaveLength(1);
    // with the rewrite saved first the merge itself has undone the join, and only the lines stand there
    expect(got.join("\n")).toContain(run);
  }, 300_000);
});

describe.skipIf(!isTestDatabase())("keeping both after one device joined two lines and another wrote them once more", () => {
  const [run, water] = ["跑步三公里。", "喝水兩公升。"];
  const note = (...paragraphs: string[]) => `${paragraphs.join("\n\n")}\n`;
  const base = note("## 週一", run, water, "## 週二");
  const joined = note("## 週一", `${run}${water}`, "## 週二");
  const copied = note("## 週一", run, water, "## 週二", run, water);

  it.each([["the copy is saved later", joined, copied], ["the joining is saved later", copied, joined]])("the copies stay: %s", async (_, first, later) => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, () => base);
    await exchange(a, b);
    await savedFrom(a, id, () => first);
    await new Promise((r) => setTimeout(r, 10));
    await savedFrom(b, id, () => later);
    await exchange(a, b);
    await exchange(b, a);
    if ((await kindOn(a, id)) === "conflict") {
      await on(a, async () => {
        const { token } = await readNoteConflict(a.owner, a.ws, id);
        await resolveNoteConflict(a.owner, a.ws, id, { token, choice: "both" });
      });
    }
    const got = (await loaded(a, id)).trimEnd().split("\n\n");
    expect(got.slice(got.indexOf("## 週二"))).toEqual(["## 週二", run, water]);
  }, 300_000);
});

describe.skipIf(!isTestDatabase())("keeping both when the words stood twice: one device joined one of them away, the other wrote them once more", () => {
  const [run, books] = ["跑步三公里。", "明天去圖書館還書。"];
  const note = (...paragraphs: string[]) => `${paragraphs.join("\n\n")}\n`;
  const base = note("## 週一", run, "## 週二", books, run);
  const joined = note("## 週一", run, "## 週二", `${books}${run}`);
  const copied = note("## 週一", run, "## 週二", books, run, "## 週三", run);

  it.each([["the copy is saved later", joined, copied], ["the joining is saved later", copied, joined]])("each is there as often as written: %s", async (_, first, later) => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, () => base);
    await exchange(a, b);
    await savedFrom(a, id, () => first);
    await new Promise((r) => setTimeout(r, 10));
    await savedFrom(b, id, () => later);
    await exchange(a, b);
    await exchange(b, a);
    if ((await kindOn(a, id)) === "conflict") {
      await on(a, async () => {
        const { token } = await readNoteConflict(a.owner, a.ws, id);
        await resolveNoteConflict(a.owner, a.ws, id, { token, choice: "both" });
      });
    }
    expect((await loaded(a, id)).trimEnd().split("\n\n")).toEqual(["## 週一", run, "## 週二", `${books}${run}`, "## 週三", run]);
  }, 300_000);
});
