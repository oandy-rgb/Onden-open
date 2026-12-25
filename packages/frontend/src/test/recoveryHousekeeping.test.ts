// What recovery keeps and hears beside the cards: refusals without words stay bounded, and the stamp mark another tab
// writes at every save (lib/saveOrder.ts) is no change of recovery.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindAccountStorage } from "../lib/accountStorage";
import { keepRefusedBase, subscribeRecovery } from "../lib/data/writeRecovery";
import { getPref, PREFS } from "../lib/prefs";

beforeEach(() => { localStorage.clear(); bindAccountStorage("u", ""); });

describe("recovery housekeeping", () => {
  it("keeps only the newest refusals that carry no words", () => {
    for (let i = 0; i < 60; i++) {
      keepRefusedBase({ method: "PATCH", path: `/api/nodes/n${i}`, body: JSON.stringify({ markdown: "", base_markdown: "text" }), idemKey: `key-${i}` }, "Denied");
    }
    const kept = JSON.parse(getPref(PREFS.lostWrites)!) as Array<{ idemKey: string }>;
    expect(kept.map((write) => write.idemKey)).toEqual(Array.from({ length: 50 }, (_, i) => `key-${i + 10}`));
  });

  it("does not wake its listeners for another tab's stamp mark", () => {
    const listener = vi.fn();
    const stop = subscribeRecovery(listener);
    window.dispatchEvent(new StorageEvent("storage", { key: PREFS.saveStampMark.key }));
    expect(listener).not.toHaveBeenCalled();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
