// @vitest-environment jsdom
// The editor knows it has focus even when the app reconfigures it just as the focus arrives (hooks/useEditorKeyboard does):
// CodeMirror drops its focus update there without the Onden patch (patches/@codemirror+view). The view is focused for
// real and no focus effect is sent by the test; e2e/browser-app/typeByHand.mjs is the same in a real browser.
import { describe, expect, it, onTestFinished } from "vitest";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { editorEmbeds, editorFocused } from "../lib/editorEmbeds";
import { seedFrom } from "./helpers/propsConfig";

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

function viewOf() {
  const slot = new Compartment();
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ extensions: [editorEmbeds(() => ({ nodes: [], from: null })), slot.of([])] }),
  });
  onTestFinished(() => { view.destroy(); document.body.innerHTML = ""; });
  const reconfigureTwice = () => {
    view.dispatch({ effects: slot.reconfigure([]) });
    view.dispatch({ effects: slot.reconfigure([]) });
  };
  return { view, reconfigureTwice };
}

describe("the editor's focus field", () => {
  it("turns on, and off again, when other updates arrive with the focus change", async () => {
    const { view, reconfigureTwice } = viewOf();
    view.focus();
    reconfigureTwice();
    await settle();
    expect(editorFocused(view.state)).toBe(true);
    view.contentDOM.blur();
    reconfigureTwice();
    await settle();
    expect(editorFocused(view.state)).toBe(false);
  });

  it("ends where the focus is, whatever order focus, blur and updates arrive in", async () => {
    const { view, reconfigureTwice } = viewOf();
    const run = seedFrom("FOCUS_SEED");
    let seed = (Math.abs(run) % 2147483646) + 1;
    const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    const steps = [() => view.focus(), () => view.contentDOM.blur(), reconfigureTwice, () => view.dispatch({})];
    for (let round = 0; round < 40; round++) {
      const ran: number[] = [];
      for (let i = 0; i < 6; i++) { const step = next(steps.length); ran.push(step); steps[step]!(); }
      await settle();
      expect(editorFocused(view.state), `FOCUS_SEED=${run}, round ${round}: ${ran.join("")}`).toBe(view.hasFocus);
    }
  });
});
