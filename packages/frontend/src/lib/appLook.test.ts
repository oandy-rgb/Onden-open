import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_APP_LOOK } from "@onden/site/appLook";
import { saveColorSeed } from "./appColors";
import { PREFS, removePref, setPrefJson, settingPref, setPref } from "./prefs";
import { publishedAppLook } from "./appLook";
import { homePublishBody } from "../modules/website/usePublishReview";
import { siteSettingsFromConfig } from "./siteSettings";

afterEach(async () => { await saveColorSeed(null); removePref(settingPref("note.font")); removePref(PREFS.fontStacks); });

describe("the look a publish sends", () => {
  it("is the app's default until the person chooses", () => {
    expect(publishedAppLook()).toEqual(DEFAULT_APP_LOOK);
  });

  it("carries the chosen colours and note font in every publish body", async () => {
    await saveColorSeed({ accent: "#2f6b4f", paper: "#f3f2ea" });
    setPref(settingPref("note.font"), "sans");
    expect(homePublishBody(siteSettingsFromConfig(null)).app_look).toEqual({ accent: "#2f6b4f", paper: "#f3f2ea", font: "sans" });
  });

  it("turns a font installed on this computer into the nearest built-in face", () => {
    const faces = ['"Sarasa Mono TC"', '"DFKai-SB"', '"LXGW WenKai"', '"PingFang TC"', '"Microsoft JhengHei"', "system-ui, -apple-system", '"Source Han Serif"', '"PMingLiU"', '"Noto Sans TC"', '"Comic"'].map((name) => {
      setPrefJson(PREFS.fontStacks, { ui: null, body: `${name}, var(--ac-font-serif)` });
      return publishedAppLook().font;
    });
    expect(faces).toEqual(["mono", "kai", "kai", "sans", "sans", "sans", "serif", "serif", "sans", "sans"]);
  });
});
