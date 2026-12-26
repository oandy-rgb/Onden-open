import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";
import { resetAppState, setAppState, useAppSelector } from "../lib/appStore";
import { useSaveNotice } from "../lib/useSaveNotice";

/** The editor's typing path: each key is a store change the host renders from at once. Keys that arrive faster than
 *  React's scheduled (lower-priority) work gets a turn are modelled by yielding only to microtasks between them. It
 *  runs outside `act`, which batches updates and so never reaches React's nested-update limit. */
function Host() {
  const draft = useAppSelector((s) => s.overviewDraft);
  useSaveNotice("unsaved", true, "n1", draft);
  return createElement("div", null, draft);
}

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const wasAct = env.IS_REACT_ACT_ENVIRONMENT;
const renderedOnly = () => new Promise<void>((resolve) => queueMicrotask(resolve));

afterEach(() => { env.IS_REACT_ACT_ENVIRONMENT = wasAct; resetAppState(); });

describe("the save notice while typing fast", () => {
  it("takes a long burst of keys without reaching React's update limit", async () => {
    env.IS_REACT_ACT_ENVIRONMENT = false;
    const element = document.createElement("div");
    const root = createRoot(element);
    flushSync(() => root.render(createElement(Host)));
    let draft = "";
    for (let key = 0; key < 200; key++) {
      draft += "a";
      setAppState({ overviewDraft: draft });
      await renderedOnly();
      expect(element.textContent).toBe(draft); // the key was rendered before the next one
    }
    expect(element.textContent).toBe(draft);
    root.unmount();
  });
});
