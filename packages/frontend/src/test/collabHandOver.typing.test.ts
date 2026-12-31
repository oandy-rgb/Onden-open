// A room lets go of a note with words it never had: recorded typing takes the body over, and once the server has the words the
// note says it is saved (not the "unsaved" the draft was left with while the room had it).
import { expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping = true; });
import { eachTestStartsClean, peopleOnNote } from "./helpers/collabPages";

eachTestStartsClean();

it.each([["restarted and crashed", false], ["restarted and stored", true]] as const)("handed to recorded typing after the server %s: delivered, the status is saved", async (_what, stored) => {
  const { server, pages: [ann] } = await peopleOnNote("ann");
  ann!.disconnect();
  ann!.type("‹a›", 1);
  await vi.advanceTimersByTimeAsync(1000);
  await server.restart(stored);
  await ann!.reconnect();
  for (let turn = 0; turn < 600; turn++) await vi.advanceTimersByTimeAsync(100);
  expect(server.body).toContain("‹a›");
  expect({ inRoom: ann!.inRoom, status: ann!.status }).toEqual({ inRoom: false, status: "saved" });
});
