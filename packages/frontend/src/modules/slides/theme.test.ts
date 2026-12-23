import { describe, expect, it } from "vitest";
import { deckVars } from "@onden/site/look";
import { siteLookOf, themeStyle } from "./theme";

const device = { accent: "#9c3a48", paper: "#f8f4ec", font: "serif" } as const;
const siteColours = { accent: "#36589a", paper: "#f3f3f0", font: "kai" } as const;
const chrome = (extra: object = {}) => ({ style: { preset: "folio", scheme: "light" }, app_look: siteColours, ...extra });
const drawn = (stored: Record<string, unknown> | null) => themeStyle("site", siteLookOf(stored, device), "light");

describe("slides follow the website", () => {
  it("takes the website's colours and note font when nothing is set for slides", () => {
    expect(drawn(chrome())).toEqual({ preset: "folio", scheme: "light", ...siteColours });
    expect(deckVars(drawn(chrome()))["--s-font-b"]).toContain("--ac-font-kai");
  });

  it("keeps a slide colour of its own when the site's colours change, and only that item", () => {
    const own = { slides_colors: { accent: "#2f6b4f" } };
    expect(drawn(chrome(own))).toMatchObject({ accent: "#2f6b4f", paper: siteColours.paper });
    const changed = chrome({ ...own, app_look: { ...siteColours, accent: "#9a5212", paper: "#faf4e8" } });
    expect(drawn(changed)).toMatchObject({ accent: "#2f6b4f", paper: "#faf4e8" });
  });

  it("follows the website again once the slide colour is taken back, and ignores a bad one", () => {
    for (const slides_colors of [undefined, {}, { accent: "red;}" }]) {
      expect(drawn(chrome({ slides_colors }))).toMatchObject({ accent: siteColours.accent, paper: siteColours.paper });
    }
  });

  it("draws an older or missing design with this device's app look", () => {
    for (const stored of [null, {}, { style: null }, { style: { preset: "neon" } }]) {
      expect(drawn(stored)).toEqual({ preset: "quiet", scheme: "light", ...device });
    }
  });

  it("keeps the theme a note chose: dark stays dark, paper stays light and serif", () => {
    const look = siteLookOf(chrome({ slides_colors: { accent: "#2f6b4f" } }), device);
    expect(themeStyle("dark", look, "light")).toMatchObject({ scheme: "dark", accent: "#2f6b4f", font: "kai" });
    expect(themeStyle("paper", look, "dark")).toMatchObject({ preset: "paper", scheme: "light", accent: "#2f6b4f", font: null });
  });

  it("uses Onden's own light or dark only where the website follows its visitor", () => {
    const system = siteLookOf({ style: { preset: "quiet", scheme: "system" } }, device);
    expect(themeStyle("site", system, "dark").scheme).toBe("dark");
    expect(themeStyle("site", system, "light").scheme).toBe("light");
  });
});
