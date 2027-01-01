// collabTabs.egWalker.test.ts again, with recorded typing sent (lib/data/typingDue.ts RECORDS_TYPING).
import { it, vi } from "vitest";
vi.hoisted(() => { (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping = true; });
import "./collabTabs.egWalker.test";
import { rooms } from "./helpers/collabPages";
import { runTabs } from "./helpers/collabTabsRandom";

// One round the random run found, kept as it was: words typed out of the room are refused by the server and kept for the person,
// who has to be told. (The hooks of the imported file start it clean.)
it("seed 856548416 run 25: words kept for the person are told", async () => {
  rooms.kind = "eg-walker";
  await runTabs(856548416, 25);
}, 60_000);
