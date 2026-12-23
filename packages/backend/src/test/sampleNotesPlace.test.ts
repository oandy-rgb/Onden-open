// The sample notes say where the notes are kept: "這個瀏覽器" in a web page, the installed app in the app,
// and never the trial's name (browser/sampleNotes.ts sampleNoteDrafts).
import { describe, expect, it } from "vitest";
import { sampleNoteDrafts } from "../browser/sampleNotes.js";

const text = (place: "browser" | "app") => sampleNoteDrafts(place, "t1", "t2").map((n) => `${n.title}\n${n.markdown}`).join("\n\n");

describe("sample notes' words", () => {
  it("a web page says this browser", () => {
    expect(text("browser")).toContain("只存在這個瀏覽器");
  });
  it("the app says this app on this device, and the word 瀏覽器 appears nowhere", () => {
    const words = text("app");
    expect(words).toContain("只存在這台裝置上的這個 App");
    expect(words).not.toContain("瀏覽器");
  });
  it("neither says 試用版 any more, and the welcome note keeps one title in both places", () => {
    for (const place of ["browser", "app"] as const) expect(text(place)).not.toContain("試用版");
    expect(sampleNoteDrafts("app", "a", "b")[0].title).toBe(sampleNoteDrafts("browser", "a", "b")[0].title);
  });
  it("negative control: with the place ignored the app test would fail", () => {
    // What the old wording did: the same sentence for every place.
    const ignoring = text("browser");
    expect(ignoring).toContain("瀏覽器");
  });
});
