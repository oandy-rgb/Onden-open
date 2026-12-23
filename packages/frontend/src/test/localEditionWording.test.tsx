// "Where are my notes" is answered in one place (lib/localOnlyStatus.ts localPlace / thisPlace, words in
// @onden/markdown/contract (localPlace)). A web page says "this browser"; the installed app says "this app on this device",
// and no screen of the local edition says 瀏覽器 or 試用版 inside the app.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { localPlace, thisPlace, thisPlaceFor } from "../lib/localOnlyStatus";
import { ZH_TW_LATE } from "../lib/i18n.zh-TW.late";
import StartChoice from "../browserApp/StartChoice";
import { startingText } from "../browserApp/startingText";

type Bridge = { isNativePlatform: () => boolean };
const inApp = () => { (window as { Capacitor?: Bridge }).Capacitor = { isNativePlatform: () => true }; };
afterEach(() => { cleanup(); delete (window as { Capacitor?: Bridge }).Capacitor; vi.restoreAllMocks(); });

/** Every sentence of the dictionary that says where the notes are, filled in for the current place. */
const placeSentences = () => Object.entries(ZH_TW_LATE).filter(([en]) => en.includes("{place}")).map(([, zh]) => zh.replaceAll("{place}", thisPlaceFor(true)));

describe("where the notes are", () => {
  it("is the browser in a web page and the app in the installed app", () => {
    expect([localPlace(), thisPlace()]).toEqual(["browser", "this browser"]);
    inApp();
    expect([localPlace(), thisPlace()]).toEqual(["app", "this app on this device"]);
  });

  it("the web page's sentences name the browser", () => {
    const lines = placeSentences();
    expect(lines.length).toBeGreaterThan(10);
    expect(lines.some((line) => line.includes("只存在這個瀏覽器"))).toBe(true);
  });

  it("in the app no sentence says 瀏覽器 or 試用版", () => {
    inApp();
    const lines = placeSentences();
    expect(lines.length).toBeGreaterThan(10);
    expect(lines.filter((line) => /瀏覽器|試用/.test(line))).toEqual([]);
    expect(lines.some((line) => line.includes("只存在這台裝置上的這個 App"))).toBe(true);
  });

  it("the first screen and the opening line follow the place, in both languages", () => {
    inApp();
    for (const lang of ["zh-TW", "en-US"]) {
      vi.spyOn(navigator, "language", "get").mockReturnValue(lang);
      const { container, unmount } = render(<StartChoice onUse={() => {}} onTemporary={() => {}} onBring={() => {}} />);
      expect(container.textContent).not.toMatch(/瀏覽器|試用|[Bb]rowser|[Tt]rial/);
      unmount();
    }
    expect(startingText(null, "zh-TW")).not.toMatch(/試用|瀏覽器/);
  });

  it("negative control: the same first screen in a web page does say browser", () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("zh-TW");
    const { container } = render(<StartChoice onUse={() => {}} onTemporary={() => {}} onBring={() => {}} />);
    expect(container.textContent).toContain("這個瀏覽器");
  });
});
